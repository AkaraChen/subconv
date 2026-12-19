import { createProxy, ProxyType } from '@subconverter/core';
import { timingSafeEqual } from 'hono/utils/buffer';
import { uniformInt } from 'pure-rand/distribution/uniformInt';
import { xoroshiro128plus } from 'pure-rand/generator/xoroshiro128plus';
import { emitSubscription, filterNodes } from './stages';
import type { EmitResult, Env, OutputFormat, ProxyNode, TargetClient } from './types';

export { timingSafeEqual };

// ============================================================================
// Constant-Time Auth (Hono SHA-256 timingSafeEqual, fail-closed)
// ============================================================================

export async function authenticateRequest(url: URL, env: Env): Promise<boolean> {
  const expected = env.PROXY_TOKEN?.trim();
  const provided = url.searchParams.get('password');
  if (!expected || !provided) return false;
  return timingSafeEqual(provided, expected);
}

// ============================================================================
// Uniform-Time Floor & HMAC-SHA256 Rotating Decoy Generator
// ============================================================================

export const DEFAULT_DECOY_ROTATE_MS = 3_600_000;

const enc = new TextEncoder();
let fallbackSecret: string | undefined;

export async function waitForResponseFloor(
  startedAt: number,
  minMs: number,
  jitterMs: number,
): Promise<void> {
  if (minMs <= 0 && jitterMs <= 0) return;
  const jitter =
    jitterMs > 0 ? (crypto.getRandomValues(new Uint32Array(1))[0]! % (jitterMs + 1)) : 0;
  const remaining = Math.max(0, minMs) + jitter - (Date.now() - startedAt);
  if (remaining > 0) await new Promise<void>((r) => setTimeout(r, remaining));
}

export async function deriveDecoySeed(options: {
  serverSecret?: string;
  password: string;
  nowMs?: number;
  rotateMs?: number;
}): Promise<Uint8Array> {
  const secret = options.serverSecret?.trim() || (fallbackSecret ??= crypto.randomUUID());
  const rotateMs = options.rotateMs && options.rotateMs > 0 ? options.rotateMs : DEFAULT_DECOY_ROTATE_MS;
  const bucket = Math.floor((options.nowMs ?? Date.now()) / rotateMs);
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${bucket}|${options.password}`)));
}

const REGIONS = [
  ['hk', '🇭🇰', '香港', 'HongKong'],
  ['jp', '🇯🇵', '日本', 'Tokyo'],
  ['sg', '🇸🇬', '新加坡', 'Singapore'],
  ['us', '🇺🇸', '美国', 'LosAngeles'],
  ['tw', '🇹🇼', '台湾', 'Taiwan'],
  ['kr', '🇰🇷', '韩国', 'Seoul'],
  ['de', '🇩🇪', '德国', 'Frankfurt'],
  ['gb', '🇬🇧', '英国', 'London'],
] as const;

const SS_CIPHERS = ['aes-256-gcm', 'aes-128-gcm', 'chacha20-ietf-poly1305'] as const;
const TLS_PORTS = [443, 8443, 2053, 2083, 2087, 2096] as const;
const WS_PATHS = ['/ws', '/ray', '/v2', '/stream', '/edge'] as const;
const REALITY_SNIS = ['www.microsoft.com', 'www.apple.com', 'cdn.jsdelivr.net'] as const;
const TIERS = ['IEPL', 'BGP', 'IPLC', 'Premium', 'STD', 'Direct'] as const;
const WORDS = ['cloud', 'edge', 'node', 'fast', 'link', 'route', 'relay', 'core', 'mesh', 'hub'] as const;
const TLDS = ['net', 'com', 'io', 'org', 'co', 'xyz'] as const;
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function buildDecoyNodesFromSeed(
  seedBytes: Uint8Array,
  customDomains?: readonly string[],
): ProxyNode[] {
  const view = new DataView(seedBytes.buffer, seedBytes.byteOffset, seedBytes.byteLength);
  const seed = view.getInt32(0, true) ^ view.getInt32(4, true) ^ view.getInt32(8, true) ^ view.getInt32(12, true);
  const rng = xoroshiro128plus(seed);

  const int = (min: number, max: number) => uniformInt(rng, min, max);
  const pick = <T,>(arr: readonly T[]): T => arr[int(0, arr.length - 1)]!;
  const str = (chars: string, len: number) =>
    Array.from({ length: len }, () => chars[int(0, chars.length - 1)]!).join('');
  const uuid = () =>
    `${str('0123456789abcdef', 8)}-${str('0123456789abcdef', 4)}-4${str('0123456789abcdef', 3)}-8${str('0123456789abcdef', 3)}-${str('0123456789abcdef', 12)}`;

  const domains =
    customDomains?.length
      ? [...customDomains]
      : Array.from({ length: int(1, 3) }, () => `${pick(WORDS)}${pick(WORDS)}-${str(ALNUM, 4)}.${pick(TLDS)}`);

  const style = int(0, 3);
  const regions = [...REGIONS].sort(() => int(-1, 1)).slice(0, int(3, 6));
  const protos = pick([
    [ProxyType.Shadowsocks, ProxyType.Trojan, ProxyType.VMess],
    [ProxyType.Trojan, ProxyType.VLESS, ProxyType.Hysteria2],
    [ProxyType.Shadowsocks, ProxyType.VLESS, ProxyType.Trojan],
  ] as const);

  const counts = new Map<string, number>();
  return Array.from({ length: int(8, 16) }, (_, i) => {
    const [code, flag, zh, en] = regions[i % regions.length]!;
    const n = (counts.get(code) ?? 0) + 1;
    counts.set(code, n);
    const num = String(n).padStart(2, '0');
    const tier = pick(TIERS);
    const host = `${code}${n}-${str(ALNUM, 4)}.${pick(domains)}`;

    const p = createProxy();
    p.type = pick(protos);
    p.hostname = host;
    p.udp = true;
    p.remark =
      style === 0 ? `${flag} ${zh} ${num} | ${tier}` :
      style === 1 ? `${flag} ${code.toUpperCase()}-${num} ${tier}` :
      style === 2 ? `${en} ${num}` : `${zh} ${tier} ${num}`;

    if (p.type === ProxyType.Shadowsocks) {
      p.port = int(0, 1) ? int(10000, 59999) : 8388;
      p.encryptMethod = pick(SS_CIPHERS);
      p.password = str(ALNUM, 20);
    } else if (p.type === ProxyType.Trojan || p.type === ProxyType.Hysteria2) {
      p.port = p.type === ProxyType.Trojan ? pick(TLS_PORTS) : int(20000, 59999);
      p.password = str(ALNUM, 24);
      p.tlsSecure = true;
      p.sni = p.serverName = host;
    } else if (p.type === ProxyType.VMess) {
      p.port = pick(TLS_PORTS);
      p.userId = uuid();
      p.encryptMethod = 'auto';
      p.transferProtocol = 'ws';
      p.path = pick(WS_PATHS);
      p.host = p.sni = p.serverName = host;
      p.tlsSecure = true;
    } else {
      p.port = pick(TLS_PORTS);
      p.userId = uuid();
      p.encryptMethod = 'none';
      p.tlsSecure = true;
      p.flow = 'xtls-rprx-vision';
      p.fingerprint = 'chrome';
      p.sni = p.serverName = pick(REALITY_SNIS);
      p.publicKey = str(B64, 43);
      p.shortId = str('0123456789abcdef', 8);
    }
    return p;
  });
}

export interface DecoyEmitOptions {
  format: OutputFormat;
  client: TargetClient;
  password: string;
  include?: RegExp;
  exclude?: RegExp;
  serverSecret?: string;
  rotateMs?: number;
  nowMs?: number;
  customDomains?: readonly string[];
}

export async function emitDecoySubscription(options: DecoyEmitOptions): Promise<EmitResult> {
  const seed = await deriveDecoySeed(options);
  const nodes = filterNodes(buildDecoyNodesFromSeed(seed, options.customDomains), {
    include: options.include,
    exclude: options.exclude,
  });
  return emitSubscription(nodes, options.format, options.client);
}
