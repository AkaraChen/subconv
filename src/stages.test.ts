import { describe, expect, it } from 'bun:test';
import { base64Encode, ProxyType } from '@subconverter/core';
import { parseQuery, resolveRuntimeConfig } from './config';
import { defaultConvertStage, emitSubscription } from './stages';
import type { ConvertContext, Env, UpstreamConfig } from './types';

const ssInfo = base64Encode('aes-256-gcm:ss-pass-01');
const vmessJson = JSON.stringify({
  v: '2',
  ps: 'SG VMess WS',
  add: 'sg.example.com',
  port: '443',
  id: '11111111-2222-3333-4444-555555555555',
  aid: '0',
  scy: 'auto',
  net: 'ws',
  host: 'cdn.example.com',
  path: '/ws',
  tls: 'tls',
});

const PRIMARY_SUB = base64Encode(
  [
    `ss://${ssInfo}@hk.example.com:8388#HK%20Shadowsocks`,
    `vmess://${base64Encode(vmessJson)}`,
    'trojan://trojan-secret@us.example.com:443?sni=us.example.com#US%20Trojan',
    'vless://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@de.example.com:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=public-key-123&sid=abcd#DE%20VLESS%20Reality',
  ].join('\n'),
);

const BACKUP_SUB = base64Encode(
  [
    `ss://${ssInfo}@hk.example.com:8388#HK%20Dup`,
    'trojan://backup-secret@tw.example.com:443?sni=tw.example.com#TW%20Backup',
  ].join('\n'),
);

const upstreams: UpstreamConfig[] = [
  { id: 'primary', name: 'Primary', url: 'https://a.test/sub', enabled: true },
  { id: 'backup', name: 'Backup', url: 'https://b.test/sub', enabled: true },
];

function makeCtx(bodies: Array<{ id: string; body: string }>, envOverrides: Env = {}): ConvertContext {
  const url = new URL('https://worker.test/sub?format=clash');
  const parsed = parseQuery(url.searchParams);
  if (!parsed.ok) throw new Error('Invalid query');
  const env: Env = { PROXY_TOKEN: 'secret', ...envOverrides };

  return {
    request: new Request(url),
    env,
    query: parsed.value,
    config: resolveRuntimeConfig(env),
    upstreams,
    state: {},
    fetcher: fetch,
    fetched: {
      items: bodies.map((b) => ({
        upstreamId: b.id,
        upstreamName: b.id,
        url: `https://mock.local/${b.id}`,
        status: 200,
        contentType: 'text/plain',
        headers: {},
        body: b.body,
      })),
    },
  };
}

describe('stages (convert & emit)', () => {
  it('parses ss, vmess, trojan, and vless via @subconverter/core', async () => {
    const ir = await defaultConvertStage(makeCtx([{ id: 'primary', body: PRIMARY_SUB }]));
    expect(ir.nodes.map((n) => [n.type, n.remark])).toEqual([
      [ProxyType.Shadowsocks, 'HK Shadowsocks'],
      [ProxyType.VMess, 'SG VMess WS'],
      [ProxyType.Trojan, 'US Trojan'],
      [ProxyType.VLESS, 'DE VLESS Reality'],
    ]);
  });

  it('aggregates multiple upstreams and applies env INCLUDE/EXCLUDE filters', async () => {
    const aggregated = await defaultConvertStage(
      makeCtx([
        { id: 'primary', body: PRIMARY_SUB },
        { id: 'backup', body: BACKUP_SUB },
      ]),
    );
    expect(aggregated.nodes).toHaveLength(6);

    const filtered = await defaultConvertStage(
      makeCtx([{ id: 'primary', body: PRIMARY_SUB }], { INCLUDE: 'HK|SG|US', EXCLUDE: 'SG' }),
    );
    expect(filtered.nodes.map((n) => n.remark)).toEqual(['HK Shadowsocks', 'US Trojan']);
  });

  it('emits Clash.Meta, legacy Clash, sing-box, Surfboard, Loon, Surge, and QuanX', async () => {
    const ir = await defaultConvertStage(makeCtx([{ id: 'primary', body: PRIMARY_SUB }]));

    const clashMeta = String(emitSubscription(ir.nodes, 'clash', 'clash-meta').body);
    expect(clashMeta).toContain('type: vless');
    expect(clashMeta).toContain('public-key: public-key-123');

    const warnings: string[] = [];
    expect(String(emitSubscription(ir.nodes, 'clash', 'clash', warnings).body)).not.toContain('type: vless');
    expect(warnings).toHaveLength(1);

    const singbox = JSON.parse(String(emitSubscription(ir.nodes, 'singbox', 'sing-box').body)) as {
      outbounds: Array<{ type: string; tag: string }>;
    };
    expect(singbox.outbounds.some((o) => o.tag === 'DE VLESS Reality')).toBe(true);

    expect(String(emitSubscription(ir.nodes, 'surfboard', 'surfboard').body)).toContain(
      'HK Shadowsocks = ss, hk.example.com, 8388',
    );
    expect(String(emitSubscription(ir.nodes, 'loon', 'loon').body)).toContain(
      'HK Shadowsocks = Shadowsocks,hk.example.com,8388',
    );
    expect(String(emitSubscription(ir.nodes, 'surge', 'surge').body)).toContain(
      'HK Shadowsocks = ss, hk.example.com, 8388',
    );
    expect(String(emitSubscription(ir.nodes, 'quanx', 'quanx').body)).toContain(
      'shadowsocks = hk.example.com:8388',
    );
  });
});
