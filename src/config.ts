import * as v from 'valibot';
import type {
  Env,
  OutputFormat,
  ParsedQuery,
  RuntimeConfig,
  TargetClient,
  UpstreamConfig,
} from './types';

// ============================================================================
// URL Query Schema (`password`, `format`, `client`)
// ============================================================================

export const ALLOWED_FORMATS = [
  'clash',
  'clashr',
  'singbox',
  'surge',
  'surfboard',
  'loon',
  'quanx',
  'quan',
  'mellow',
  'v2ray',
  'mixed',
  'base64',
] as const satisfies readonly OutputFormat[];

export const ALLOWED_CLIENTS = [
  'clash',
  'clash-meta',
  'mihomo',
  'stash',
  'clashr',
  'sing-box',
  'surge',
  'surfboard',
  'loon',
  'quanx',
  'quan',
  'mellow',
  'v2ray',
  'raw',
] as const satisfies readonly TargetClient[];

const CLIENT_TO_FORMAT: Record<TargetClient, OutputFormat> = {
  clash: 'clash',
  'clash-meta': 'clash',
  mihomo: 'clash',
  stash: 'clash',
  clashr: 'clashr',
  'sing-box': 'singbox',
  surge: 'surge',
  surfboard: 'surfboard',
  loon: 'loon',
  quanx: 'quanx',
  quan: 'quan',
  mellow: 'mellow',
  v2ray: 'base64',
  raw: 'base64',
};

const FORMAT_TO_CLIENT: Record<OutputFormat, TargetClient> = {
  clash: 'clash-meta',
  clashr: 'clashr',
  singbox: 'sing-box',
  surge: 'surge',
  surfboard: 'surfboard',
  loon: 'loon',
  quanx: 'quanx',
  quan: 'quan',
  mellow: 'mellow',
  v2ray: 'v2ray',
  mixed: 'v2ray',
  base64: 'v2ray',
};

const optionalPicklist = <T extends readonly [string, ...string[]]>(values: T) =>
  v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.toLowerCase(),
      v.union([v.literal(''), v.picklist(values)]),
      v.transform((s): T[number] | undefined => (s === '' ? undefined : (s as T[number]))),
    ),
  );

export const querySchema = v.object({
  password: v.optional(v.string()),
  format: optionalPicklist(ALLOWED_FORMATS),
  client: optionalPicklist(ALLOWED_CLIENTS),
});

export type ValidatedQueryInput = v.InferOutput<typeof querySchema>;

export interface QueryValidationError {
  field: string;
  message: string;
}

export type QueryParseResult =
  | { ok: true; value: ParsedQuery }
  | { ok: false; errors: QueryValidationError[] };

export function resolveFormatAndClient(input: {
  format?: OutputFormat;
  client?: TargetClient;
}): { format: OutputFormat; client: TargetClient } {
  const format = input.format ?? (input.client ? CLIENT_TO_FORMAT[input.client] : 'clash');
  return { format, client: input.client ?? FORMAT_TO_CLIENT[format] };
}

export function resolveRequestedFormat(searchParams: URLSearchParams): {
  format: OutputFormat;
  client: TargetClient;
} {
  const format = v.safeParse(optionalPicklist(ALLOWED_FORMATS), searchParams.get('format') ?? undefined);
  const client = v.safeParse(optionalPicklist(ALLOWED_CLIENTS), searchParams.get('client') ?? undefined);
  return resolveFormatAndClient({
    format: format.success ? format.output : undefined,
    client: client.success ? client.output : undefined,
  });
}

export function parseQuery(searchParams: URLSearchParams): QueryParseResult {
  const raw = Object.fromEntries(searchParams.entries());
  const parsed = v.safeParse(querySchema, raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.issues.map((i) => ({
        field: String(i.path?.[0]?.key ?? 'query'),
        message: i.message,
      })),
    };
  }
  return { ok: true, value: { ...resolveFormatAndClient(parsed.output), raw } };
}

// ============================================================================
// Env Runtime Config (Graceful Defaults)
// ============================================================================

const parseOr = <S extends v.GenericSchema, F>(
  schema: S,
  input: unknown,
  fallback: F,
): v.InferOutput<S> | F => {
  const r = v.safeParse(schema, input);
  return r.success ? r.output : fallback;
};

const envIntSchema = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(
    v.string(),
    v.trim(),
    v.regex(/^\d+$/),
    v.transform((s) => Number.parseInt(s, 10)),
    v.minValue(min),
    v.transform((n) => Math.min(n, max)),
  );

const envRegexSchema = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty(),
  v.check((s) => {
    try {
      new RegExp(s, 'i');
      return true;
    } catch {
      return false;
    }
  }),
  v.transform((s) => new RegExp(s, 'i')),
);

const envNonEmptySchema = v.pipe(v.string(), v.trim(), v.nonEmpty());

const envDomainsSchema = v.pipe(
  v.string(),
  v.transform((s) => s.split(',').map((d) => d.trim()).filter(Boolean)),
  v.minLength(1),
);

export function resolveRuntimeConfig(env: Env): RuntimeConfig {
  return {
    include: parseOr(envRegexSchema, env.INCLUDE, undefined),
    exclude: parseOr(envRegexSchema, env.EXCLUDE, undefined),
    fetchTimeoutMs: parseOr(envIntSchema(500, 30_000), env.DEFAULT_FETCH_TIMEOUT_MS, 10_000),
    minResponseMs: parseOr(envIntSchema(0), env.MIN_RESPONSE_MS, 800),
    responseJitterMs: parseOr(envIntSchema(0), env.RESPONSE_JITTER_MS, 50),
    decoySecret:
      parseOr(envNonEmptySchema, env.DECOY_SECRET, undefined) ??
      parseOr(envNonEmptySchema, env.PROXY_TOKEN, undefined),
    decoyRotateMs: parseOr(envIntSchema(1_000), env.DECOY_ROTATE_MS, 3_600_000),
    decoyDomains: parseOr(envDomainsSchema, env.DECOY_DOMAINS, undefined),
  };
}

// ============================================================================
// Env-Driven Upstreams Resolver
// ============================================================================

export const upstreams: UpstreamConfig[] = [];

const httpUrlSchema = v.pipe(
  v.string(),
  v.trim(),
  v.url(),
  v.check((u) => u.startsWith('http://') || u.startsWith('https://')),
);

const upstreamItemSchema = v.object({
  id: v.optional(v.pipe(v.string(), v.trim(), v.nonEmpty())),
  name: v.optional(v.pipe(v.string(), v.trim(), v.nonEmpty())),
  url: httpUrlSchema,
  enabled: v.optional(v.boolean(), true),
  timeoutMs: v.optional(v.number()),
  headers: v.optional(v.record(v.string(), v.string())),
});

function parseUpstreamsEnv(raw: string): UpstreamConfig[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    try {
      const parsed = v.safeParse(v.array(upstreamItemSchema), JSON.parse(trimmed));
      if (!parsed.success) return [];
      return parsed.output
        .filter((u) => u.enabled)
        .map((u, i) => ({
          ...u,
          id: u.id ?? `upstream-${i + 1}`,
          name: u.name ?? u.id ?? `Upstream ${i + 1}`,
        }));
    } catch {
      return [];
    }
  }

  return trimmed
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((entry, i): UpstreamConfig[] => {
      const eq = entry.indexOf('=');
      const hasId = eq > 0 && /^[\w-]+$/.test(entry.slice(0, eq));
      const id = hasId ? entry.slice(0, eq) : `upstream-${i + 1}`;
      const urlRes = v.safeParse(httpUrlSchema, hasId ? entry.slice(eq + 1) : entry);
      return urlRes.success ? [{ id, name: id, url: urlRes.output, enabled: true }] : [];
    });
}

export function resolveUpstreams(
  env: Env,
  fallback: readonly UpstreamConfig[] = upstreams,
): UpstreamConfig[] {
  const seen = new Set<string>();
  const resolved: UpstreamConfig[] = [];
  const push = (u: UpstreamConfig) => {
    if (!seen.has(u.id)) {
      seen.add(u.id);
      resolved.push(u);
    }
  };

  if (env.UPSTREAMS) {
    for (const u of parseUpstreamsEnv(env.UPSTREAMS)) push(u);
  }

  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith('UPSTREAM_')) continue;
    const urlRes = v.safeParse(httpUrlSchema, value);
    const id = key.slice('UPSTREAM_'.length).toLowerCase();
    if (id && urlRes.success) {
      push({ id, name: id, url: urlRes.output, enabled: true });
    }
  }

  return resolved.length > 0 ? resolved : fallback.filter((u) => u.enabled !== false);
}
