import { Hono } from 'hono';
import { sValidator } from '@hono/standard-validator';
import {
  querySchema,
  resolveFormatAndClient,
  resolveRequestedFormat,
  resolveRuntimeConfig,
  resolveUpstreams,
  upstreams as defaultUpstreams,
} from './config';
import { defaultRegistry, runPipeline, type MiddlewareRegistry } from './pipeline';
import { authenticateRequest, emitDecoySubscription, waitForResponseFloor } from './security';
import type { EmitResult, Env, PipelineBaseContext, UpstreamConfig } from './types';

export interface AppOptions {
  registry?: MiddlewareRegistry;
  upstreams?: readonly UpstreamConfig[];
  fetcher?: typeof fetch;
}

type AppEnv = { Bindings: Env };

function buildSubscriptionResponse(emitted: EmitResult, isHead: boolean): Response {
  const headers = new Headers({
    'content-type': emitted.contentType,
    'cache-control': 'no-store',
  });

  if (emitted.filename) {
    headers.set('content-disposition', `inline; filename="${emitted.filename}"`);
  }

  if (emitted.headers) {
    for (const [key, value] of Object.entries(emitted.headers)) {
      headers.set(key, value);
    }
  }

  return new Response(isHead ? null : emitted.body, { status: 200, headers });
}

async function respondWithDecoy(request: Request, env: Env, startedAt: number): Promise<Response> {
  const url = new URL(request.url);
  const config = resolveRuntimeConfig(env);
  const requested = resolveRequestedFormat(url.searchParams);

  const emitted = await emitDecoySubscription({
    format: requested.format,
    client: requested.client,
    password: url.searchParams.get('password') ?? '',
    include: config.include,
    exclude: config.exclude,
    serverSecret: config.decoySecret,
    rotateMs: config.decoyRotateMs,
    customDomains: config.decoyDomains,
  });

  await waitForResponseFloor(startedAt, config.minResponseMs, config.responseJitterMs);
  return buildSubscriptionResponse(emitted, request.method === 'HEAD');
}

/**
 * Creates a Hono app with `@hono/standard-validator` + Valibot query validation and
 * uniform-time anti-probing: invalid credentials, invalid params, or upstream failures
 * all return an indistinguishable HTTP 200 decoy subscription in the same timing window.
 */
export function createApp(options: AppOptions = {}) {
  const registry = options.registry ?? defaultRegistry;
  const fallbackUpstreams = options.upstreams ?? defaultUpstreams;
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);

  const app = new Hono<AppEnv>();

  app.get('/health', (c) => c.json({ ok: true, service: 'subconv' }));

  const queryValidator = sValidator('query', querySchema, async (result, c) => {
    if (!result.success) {
      return respondWithDecoy(c.req.raw, (c.env ?? {}) as Env, Date.now());
    }
  });

  for (const path of ['/', '/sub'] as const) {
    app.on(['GET', 'HEAD'], path, queryValidator, async (c) => {
      const startedAt = Date.now();
      const url = new URL(c.req.url);
      const env = c.env;

      if (!(await authenticateRequest(url, env))) {
        return respondWithDecoy(c.req.raw, env, startedAt);
      }

      const activeUpstreams = resolveUpstreams(env, fallbackUpstreams);
      if (activeUpstreams.length === 0) {
        return respondWithDecoy(c.req.raw, env, startedAt);
      }

      const config = resolveRuntimeConfig(env);
      const requested = resolveFormatAndClient(c.req.valid('query'));
      const baseCtx: PipelineBaseContext = {
        request: c.req.raw,
        env,
        query: {
          ...requested,
          raw: Object.fromEntries(url.searchParams.entries()),
        },
        config,
        upstreams: activeUpstreams,
        state: {},
        fetcher,
      };

      try {
        const { emitted } = await runPipeline(baseCtx, registry, {
          defaultTimeoutMs: config.fetchTimeoutMs,
        });
        await waitForResponseFloor(startedAt, config.minResponseMs, config.responseJitterMs);
        return buildSubscriptionResponse(emitted, c.req.method === 'HEAD');
      } catch {
        return respondWithDecoy(c.req.raw, env, startedAt);
      }
    });

    app.all(path, (c) => c.text('Method Not Allowed', 405));
  }

  return app;
}

export function createHandler(options: AppOptions = {}) {
  const app = createApp(options);
  return (request: Request, env: Env): Promise<Response> | Response => app.fetch(request, env);
}
