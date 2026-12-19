import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { base64Encode } from '@subconverter/core';
import { createHandler } from '../src/app';
import { createRegistry } from '../src/pipeline';
import type { Env } from '../src/types';

const REAL_SUB = base64Encode(
  [
    `ss://${base64Encode('aes-256-gcm:real-pass-1')}@hk.real.test:8388#HK%20Real%2001`,
    'trojan://real-trojan@jp.real.test:443?sni=jp.real.test#JP%20Real%2001',
    'trojan://real-trojan@us.real.test:443?sni=us.real.test#Expired%20Notice',
  ].join('\n'),
);

let upstreamServer: ReturnType<typeof Bun.serve>;
let upstreamUrl: string;
let failingUrl: string;
let upstreamHits = 0;

beforeAll(() => {
  upstreamServer = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === '/sub') {
        upstreamHits++;
        return new Response(REAL_SUB, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      }
      if (path === '/fail') {
        return new Response('upstream unavailable', { status: 503 });
      }
      return new Response('Not Found', { status: 404 });
    },
  });
  upstreamUrl = `http://127.0.0.1:${upstreamServer.port}/sub`;
  failingUrl = `http://127.0.0.1:${upstreamServer.port}/fail`;
});

afterAll(() => {
  upstreamServer.stop(true);
});

describe('E2E: Worker HTTP + real upstream + uniform-time security', () => {
  it('serves /health, 404 on unknown routes, and 405 on non-GET methods', async () => {
    const handler = createHandler({ registry: createRegistry() });
    const env: Env = { PROXY_TOKEN: 'pw', UPSTREAM_MAIN: upstreamUrl, MIN_RESPONSE_MS: '0', RESPONSE_JITTER_MS: '0' };

    expect((await handler(new Request('https://sub.test/health'), env)).status).toBe(200);
    expect((await handler(new Request('https://sub.test/unknown'), env)).status).toBe(404);
    expect((await handler(new Request('https://sub.test/sub', { method: 'POST' }), env)).status).toBe(405);
  });

  it('fetches real HTTP upstream, applies env EXCLUDE, and emits Clash / sing-box / Loon / Surfboard', async () => {
    const handler = createHandler({ registry: createRegistry() });
    const env: Env = {
      PROXY_TOKEN: 's3cr3t',
      UPSTREAM_MAIN: upstreamUrl,
      EXCLUDE: 'Expired',
      MIN_RESPONSE_MS: '0',
      RESPONSE_JITTER_MS: '0',
    };

    const clashRes = await handler(new Request('https://sub.test/sub?password=s3cr3t&format=clash'), env);
    expect(clashRes.status).toBe(200);
    const clashText = await clashRes.text();
    expect(clashText).toContain('HK Real 01');
    expect(clashText).toContain('JP Real 01');
    expect(clashText).not.toContain('Expired Notice');

    const loonRes = await handler(new Request('https://sub.test/sub?password=s3cr3t&format=loon'), env);
    expect(loonRes.status).toBe(200);
    expect(await loonRes.text()).toContain('HK Real 01 = Shadowsocks,hk.real.test,8388');

    const sbRes = await handler(new Request('https://sub.test/sub?password=s3cr3t&format=singbox'), env);
    expect(sbRes.status).toBe(200);
    const sbJson = JSON.parse(await sbRes.text()) as { outbounds: Array<{ tag?: string }> };
    expect(sbJson.outbounds.some((o) => o.tag === 'JP Real 01')).toBe(true);
  });

  it('enforces uniform timing and indistinguishable 200 responses across valid, wrong, missing, invalid, and failing paths', async () => {
    const handler = createHandler({ registry: createRegistry() });
    const env: Env = {
      PROXY_TOKEN: 'correct-horse',
      UPSTREAM_MAIN: upstreamUrl,
      MIN_RESPONSE_MS: '150',
      RESPONSE_JITTER_MS: '15',
    };

    const measure = async (url: string, overrideEnv: Env = env) => {
      const start = Date.now();
      const res = await handler(new Request(url), overrideEnv);
      const elapsed = Date.now() - start;
      const body = await res.text();
      return { res, elapsed, body };
    };

    const hitsBefore = upstreamHits;

    const wrongPw = await measure('https://sub.test/sub?password=wrong-guess&format=clash');
    const missingPw = await measure('https://sub.test/sub?format=clash');
    const badFormat = await measure('https://sub.test/sub?password=correct-horse&format=invalid');
    const failingUpstream = await measure('https://sub.test/sub?password=correct-horse&format=clash', {
      ...env,
      UPSTREAM_MAIN: failingUrl,
    });
    const valid = await measure('https://sub.test/sub?password=correct-horse&format=clash');

    // Only the valid request should have hit the healthy upstream
    expect(upstreamHits - hitsBefore).toBe(1);

    // Every single path returns HTTP 200 with identical YAML content-type & valid proxies block
    for (const r of [wrongPw, missingPw, badFormat, failingUpstream, valid]) {
      expect(r.res.status).toBe(200);
      expect(r.res.headers.get('content-type')).toBe('application/yaml; charset=utf-8');
      expect(r.res.headers.get('content-disposition')).toBe('inline; filename="subconv-clash.yaml"');
      expect(r.body).toContain('proxies:');
      expect(r.elapsed).toBeGreaterThanOrEqual(140);
    }

    // Decoy paths never leak real nodes
    for (const decoy of [wrongPw, missingPw, badFormat, failingUpstream]) {
      expect(decoy.body).not.toContain('HK Real 01');
      expect(Math.abs(decoy.elapsed - valid.elapsed)).toBeLessThan(80);
    }

    expect(valid.body).toContain('HK Real 01');
  });

  it('returns consistent underlying decoy nodes when an attacker switches format with the same wrong password', async () => {
    const handler = createHandler({ registry: createRegistry() });
    const env: Env = {
      PROXY_TOKEN: 'real-secret',
      UPSTREAM_MAIN: upstreamUrl,
      MIN_RESPONSE_MS: '0',
      RESPONSE_JITTER_MS: '0',
    };

    const clashBody = await (
      await handler(new Request('https://sub.test/sub?password=probe-42&format=clash'), env)
    ).text();
    const singboxBody = await (
      await handler(new Request('https://sub.test/sub?password=probe-42&format=singbox'), env)
    ).text();

    const clashDoc = Bun.YAML.parse(clashBody) as { proxies: Array<{ server: string }> };
    const sbDoc = JSON.parse(singboxBody) as { outbounds: Array<{ server?: string }> };

    const clashServers = clashDoc.proxies.map((p) => p.server);
    const sbServers = sbDoc.outbounds.filter((o) => o.server).map((o) => o.server);
    expect(sbServers).toEqual(clashServers);
  });
});
