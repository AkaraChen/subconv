import { describe, expect, it } from 'bun:test';
import { base64Encode, createProxy, ProxyType } from '@subconverter/core';
import { parseQuery, resolveRuntimeConfig } from './config';
import { composeStage, createRegistry, runPipeline } from './pipeline';
import type { PipelineBaseContext, UpstreamConfig } from './types';

const SAMPLE_SS = `ss://${base64Encode('aes-256-gcm:pass')}@hk.example.com:8388#HK%20Node`;
const SAMPLE_SUB = base64Encode(SAMPLE_SS);

const upstreams: UpstreamConfig[] = [
  { id: 'primary', name: 'Primary', url: 'https://mock.local/primary', enabled: true },
];

function makeBaseContext(
  queryString: string,
  fetcher: typeof fetch = async () => new Response(SAMPLE_SUB, { status: 200 }),
): PipelineBaseContext {
  const url = new URL(`https://worker.test/sub?${queryString}`);
  const parsed = parseQuery(url.searchParams);
  if (!parsed.ok) throw new Error('Invalid query');
  const env = { PROXY_TOKEN: 'secret' };
  return {
    request: new Request(url),
    env,
    query: parsed.value,
    config: resolveRuntimeConfig(env),
    upstreams,
    state: {},
    fetcher,
  };
}

describe('pipeline onion model', () => {
  it('executes middlewares in onion order across all 3 stages', async () => {
    const trace: string[] = [];
    const registry = createRegistry();

    registry.register('fetch', async (_ctx, next) => {
      trace.push('fetch:1:in');
      const r = await next();
      trace.push('fetch:1:out');
      return r;
    });
    registry.register('fetch', async (_ctx, next) => {
      trace.push('fetch:2:in');
      const r = await next();
      trace.push('fetch:2:out');
      return r;
    });
    registry.register('convert', async (_ctx, next) => {
      trace.push('convert:in');
      const r = await next();
      trace.push('convert:out');
      return r;
    });
    registry.register('emit', async (_ctx, next) => {
      trace.push('emit:in');
      const r = await next();
      trace.push('emit:out');
      return r;
    });

    await runPipeline(makeBaseContext('format=clash'), registry);
    expect(trace).toEqual([
      'fetch:1:in',
      'fetch:2:in',
      'fetch:2:out',
      'fetch:1:out',
      'convert:in',
      'convert:out',
      'emit:in',
      'emit:out',
    ]);
  });

  it('short-circuits fetch, convert, and emit stages when next() is not called', async () => {
    const regFetch = createRegistry();
    let netCalled = false;
    regFetch.register('fetch', async () => ({
      items: [
        {
          upstreamId: 'cached',
          upstreamName: 'Cached',
          url: 'cache://hit',
          status: 200,
          contentType: 'text/plain',
          headers: {},
          body: SAMPLE_SUB,
        },
      ],
    }));
    const out1 = await runPipeline(
      makeBaseContext('format=clash', async () => {
        netCalled = true;
        return new Response('nope');
      }),
      regFetch,
    );
    expect(netCalled).toBe(false);
    expect(out1.ir.nodes).toHaveLength(1);

    const regConvert = createRegistry();
    regConvert.register('convert', async () => {
      const node = createProxy();
      node.type = ProxyType.Shadowsocks;
      node.remark = 'Injected';
      node.hostname = 'inj.test';
      node.port = 9000;
      node.encryptMethod = 'aes-128-gcm';
      node.password = 'pw';
      return { nodes: [node], meta: {}, warnings: [] };
    });
    const out2 = await runPipeline(makeBaseContext('format=singbox'), regConvert);
    expect(String(out2.emitted.body)).toContain('Injected');

    const regEmit = createRegistry();
    regEmit.register('emit', async (ctx) => ({
      body: `CUSTOM:${ctx.ir.nodes.map((n) => n.remark).join(',')}`,
      contentType: 'text/plain',
    }));
    const out3 = await runPipeline(makeBaseContext('format=clash'), regEmit);
    expect(out3.emitted.body).toBe('CUSTOM:HK Node');
  });

  it('rejects calling next() multiple times inside a single middleware', async () => {
    const run = composeStage<number, number>(
      [
        async (_ctx, next) => {
          await next();
          return next();
        },
      ],
      async (ctx) => ctx,
    );
    await expect(run(1)).rejects.toThrow('next() multiple times');
  });
});
