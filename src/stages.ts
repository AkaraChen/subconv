import {
  explodeSub,
  generate,
  ProxyType,
  TargetFormat,
  utf8Decode,
  type ClashFlavor,
  type Proxy as SubconverterProxy,
} from '@subconverter/core';
import type {
  ConvertContext,
  ConvertResult,
  EmitContext,
  EmitResult,
  FetchContext,
  FetchResult,
  OutputFormat,
  ProxyNode,
  RawUpstreamPayload,
  TargetClient,
  UpstreamConfig,
} from './types';

// ============================================================================
// Stage 1: fetch
// ============================================================================

export class UpstreamFetchError extends Error {
  readonly upstreamId: string;
  readonly status?: number;

  constructor(upstreamId: string, message: string, status?: number) {
    super(message);
    this.name = 'UpstreamFetchError';
    this.upstreamId = upstreamId;
    this.status = status;
  }
}

const isBinaryContentType = (ct: string): boolean => {
  const lower = ct.toLowerCase();
  return (
    !lower.startsWith('text/') &&
    !/json|yaml|yml|xml/.test(lower) &&
    /octet-stream|gzip|binary/.test(lower)
  );
};

export function resolveTimeoutMs(upstream: UpstreamConfig, ctx: FetchContext): number {
  return upstream.timeoutMs ?? ctx.defaultTimeoutMs;
}

async function fetchSingleUpstream(
  upstream: UpstreamConfig,
  ctx: FetchContext,
): Promise<RawUpstreamPayload> {
  const timeoutMs = resolveTimeoutMs(upstream, ctx);
  const headers = new Headers(upstream.headers);

  let response: Response;
  try {
    response = await ctx.fetcher(upstream.url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new UpstreamFetchError(
      upstream.id,
      isTimeout
        ? `Upstream "${upstream.id}" timed out after ${timeoutMs}ms.`
        : `Failed to fetch upstream "${upstream.id}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!response.ok) {
    throw new UpstreamFetchError(
      upstream.id,
      `Upstream "${upstream.id}" responded with HTTP ${response.status}.`,
      response.status,
    );
  }

  const contentType = response.headers.get('content-type') ?? 'text/plain; charset=utf-8';
  const body = isBinaryContentType(contentType)
    ? new Uint8Array(await response.arrayBuffer())
    : await response.text();

  return {
    upstreamId: upstream.id,
    upstreamName: upstream.name,
    url: upstream.url,
    status: response.status,
    contentType,
    headers: Object.fromEntries(response.headers.entries()),
    body,
  };
}

export async function defaultFetchStage(ctx: FetchContext): Promise<FetchResult> {
  const items = await Promise.all(ctx.upstreams.map((u) => fetchSingleUpstream(u, ctx)));
  return { items };
}

// ============================================================================
// Stage 2: convert
// ============================================================================

export function filterNodes(
  nodes: ProxyNode[],
  options: { include?: RegExp; exclude?: RegExp },
): ProxyNode[] {
  let result = nodes;
  if (options.include) {
    const re = options.include;
    result = result.filter((n) => re.test(n.remark));
  }
  if (options.exclude) {
    const re = options.exclude;
    result = result.filter((n) => !re.test(n.remark));
  }
  return result;
}

export async function defaultConvertStage(ctx: ConvertContext): Promise<ConvertResult> {
  const nodes: ProxyNode[] = [];
  const warnings: string[] = [];

  for (const payload of ctx.fetched.items) {
    const rawText = typeof payload.body === 'string' ? payload.body : utf8Decode(payload.body);
    const trimmed = rawText.trim();
    if (!trimmed) continue;

    const parsed: SubconverterProxy[] = [];
    try {
      explodeSub(trimmed, parsed);
    } catch (err) {
      warnings.push(
        `[${payload.upstreamId}] Failed to parse subscription: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    if (parsed.length === 0) {
      warnings.push(`[${payload.upstreamId}] No supported proxy nodes found.`);
      continue;
    }

    for (const proxy of parsed) {
      nodes.push(Object.assign(proxy, { source: payload.upstreamId }));
    }
  }

  const filtered = filterNodes(nodes, {
    include: ctx.config.include,
    exclude: ctx.config.exclude,
  });

  return {
    nodes: filtered,
    meta: {
      totalParsed: nodes.length,
      totalAfterFilter: filtered.length,
      upstreams: ctx.fetched.items.map((item) => item.upstreamId),
    },
    warnings,
  };
}

// ============================================================================
// Stage 3: emit
// ============================================================================

interface FormatSpec {
  target: TargetFormat;
  contentType: string;
  filename: string;
}

const FORMAT_SPECS: Record<OutputFormat, FormatSpec> = {
  clash: { target: TargetFormat.Clash, contentType: 'application/yaml; charset=utf-8', filename: 'subconv-clash.yaml' },
  clashr: { target: TargetFormat.ClashR, contentType: 'application/yaml; charset=utf-8', filename: 'subconv-clashr.yaml' },
  singbox: { target: TargetFormat.SingBox, contentType: 'application/json; charset=utf-8', filename: 'subconv-singbox.json' },
  surge: { target: TargetFormat.Surge, contentType: 'text/plain; charset=utf-8', filename: 'subconv-surge.conf' },
  surfboard: { target: TargetFormat.Surfboard, contentType: 'text/plain; charset=utf-8', filename: 'subconv-surfboard.conf' },
  loon: { target: TargetFormat.Loon, contentType: 'text/plain; charset=utf-8', filename: 'subconv-loon.conf' },
  quanx: { target: TargetFormat.QuantumultX, contentType: 'text/plain; charset=utf-8', filename: 'subconv-quanx.conf' },
  quan: { target: TargetFormat.Quantumult, contentType: 'text/plain; charset=utf-8', filename: 'subconv-quan.conf' },
  mellow: { target: TargetFormat.Mellow, contentType: 'text/plain; charset=utf-8', filename: 'subconv-mellow.conf' },
  v2ray: { target: TargetFormat.V2Ray, contentType: 'text/plain; charset=utf-8', filename: 'subconv-v2ray.txt' },
  mixed: { target: TargetFormat.Mixed, contentType: 'text/plain; charset=utf-8', filename: 'subconv-mixed.txt' },
  base64: { target: TargetFormat.Mixed, contentType: 'text/plain; charset=utf-8', filename: 'subconv-base64.txt' },
};

function deduplicateRemarks(nodes: readonly ProxyNode[]): ProxyNode[] {
  const counts = new Map<string, number>();
  return nodes.map((node) => {
    const base = node.remark.trim() || `${node.hostname}:${node.port}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const remark = seen === 0 ? base : `${base} (${seen + 1})`;
    return { ...node, remark };
  });
}

function resolveClashFlavor(client: TargetClient): ClashFlavor {
  if (client === 'clash') return 'premium';
  if (client === 'stash') return 'stash';
  return 'mihomo';
}

export function emitSubscription(
  nodes: readonly ProxyNode[],
  format: OutputFormat,
  client: TargetClient,
  warnings: string[] = [],
): EmitResult {
  const spec = FORMAT_SPECS[format];
  const uniqueNodes = deduplicateRemarks(nodes);

  if (format === 'clash' && client === 'clash') {
    for (const node of uniqueNodes) {
      if (node.type === ProxyType.VLESS) {
        warnings.push(`Skipped vless node "${node.remark}" for legacy clash client.`);
      }
    }
  }

  const body = generate(uniqueNodes, {
    target: spec.target,
    ...(format === 'clash'
      ? { settings: { clashFlavor: resolveClashFlavor(client), clashNewFieldName: true } }
      : {}),
  });

  return {
    body,
    contentType: spec.contentType,
    filename: spec.filename,
  };
}

export async function defaultEmitStage(ctx: EmitContext): Promise<EmitResult> {
  return emitSubscription(ctx.ir.nodes, ctx.query.format, ctx.query.client, ctx.ir.warnings);
}
