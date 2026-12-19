import type { Proxy as SubconverterProxy } from '@subconverter/core';

export type { SubconverterProxy };

export interface Env {
  /** Shared secret used to authenticate incoming requests via `?password=`. */
  PROXY_TOKEN?: string;
  /**
   * Upstream subscription definitions in JSON array format, `id=url` list,
   * or comma/newline-separated URLs. Alternatively use `UPSTREAM_<ID>=<url>`.
   */
  UPSTREAMS?: string;
  /** Optional regex to keep only matching node names (graceful default: keep all). */
  INCLUDE?: string;
  /** Optional regex to exclude matching node names (graceful default: exclude none). */
  EXCLUDE?: string;
  /** Optional default upstream fetch timeout in milliseconds (default: `10000`). */
  DEFAULT_FETCH_TIMEOUT_MS?: string;
  /** Minimum response time floor in ms for uniform-time anti-probing (default: `800`). */
  MIN_RESPONSE_MS?: string;
  /** Random jitter added on top of MIN_RESPONSE_MS in ms (default: `50`). */
  RESPONSE_JITTER_MS?: string;
  /** Dedicated HMAC secret for decoy node derivation (falls back to `PROXY_TOKEN`). */
  DECOY_SECRET?: string;
  /** Decoy rotation period in milliseconds (default: `3600000` = 1 hour). */
  DECOY_ROTATE_MS?: string;
  /** Optional comma-separated custom domains for decoy node hostnames. */
  DECOY_DOMAINS?: string;
  /** Dynamic per-upstream env vars, e.g. `UPSTREAM_PRIMARY=https://...`. */
  [key: `UPSTREAM_${string}`]: string | undefined;
}

export type OutputFormat =
  | 'clash'
  | 'clashr'
  | 'singbox'
  | 'surge'
  | 'surfboard'
  | 'loon'
  | 'quanx'
  | 'quan'
  | 'mellow'
  | 'v2ray'
  | 'mixed'
  | 'base64';

export type TargetClient =
  | 'clash'
  | 'clash-meta'
  | 'mihomo'
  | 'stash'
  | 'clashr'
  | 'sing-box'
  | 'surge'
  | 'surfboard'
  | 'loon'
  | 'quanx'
  | 'quan'
  | 'mellow'
  | 'v2ray'
  | 'raw';

export interface UpstreamConfig {
  id: string;
  name: string;
  url: string;
  enabled?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

/** Validated URL query parameters (minimal surface for easy manual typing). */
export interface ParsedQuery {
  format: OutputFormat;
  client: TargetClient;
  raw: Record<string, string>;
}

/** Env-driven runtime settings resolved with graceful defaults. */
export interface RuntimeConfig {
  include?: RegExp;
  exclude?: RegExp;
  fetchTimeoutMs: number;
  minResponseMs: number;
  responseJitterMs: number;
  decoySecret?: string;
  decoyRotateMs: number;
  decoyDomains?: string[];
}

/**
 * Canonical IR node: directly extends `@subconverter/core`'s `Proxy` (covering all 14
 * protocols without a lossy translation layer) with lightweight middleware metadata.
 */
export interface ProxyNode extends SubconverterProxy {
  source?: string;
  tags?: string[];
  extra?: Record<string, unknown>;
}

export interface SubscriptionIR {
  nodes: ProxyNode[];
  meta: Record<string, unknown>;
  warnings: string[];
}

export interface RawUpstreamPayload {
  upstreamId: string;
  upstreamName: string;
  url: string;
  status: number;
  contentType: string;
  headers: Record<string, string>;
  body: string | Uint8Array;
}

export interface FetchResult {
  items: RawUpstreamPayload[];
}

export type ConvertResult = SubscriptionIR;

export interface EmitResult {
  body: string | Uint8Array;
  contentType: string;
  filename?: string;
  headers?: Record<string, string>;
}

export interface PipelineBaseContext {
  request: Request;
  env: Env;
  query: ParsedQuery;
  config: RuntimeConfig;
  upstreams: UpstreamConfig[];
  state: Record<string, unknown>;
  fetcher: typeof fetch;
}

export interface FetchContext extends PipelineBaseContext {
  defaultTimeoutMs: number;
}

export interface ConvertContext extends PipelineBaseContext {
  fetched: FetchResult;
}

export interface EmitContext extends PipelineBaseContext {
  fetched: FetchResult;
  ir: ConvertResult;
}

export type Next<TResult> = () => Promise<TResult>;

export type FetchMiddleware = (
  ctx: FetchContext,
  next: Next<FetchResult>,
) => Promise<FetchResult> | FetchResult;

export type ConvertMiddleware = (
  ctx: ConvertContext,
  next: Next<ConvertResult>,
) => Promise<ConvertResult> | ConvertResult;

export type EmitMiddleware = (
  ctx: EmitContext,
  next: Next<EmitResult>,
) => Promise<EmitResult> | EmitResult;

export type MiddlewarePoint = 'fetch' | 'convert' | 'emit';

export interface MiddlewareMap {
  fetch: FetchMiddleware;
  convert: ConvertMiddleware;
  emit: EmitMiddleware;
}
