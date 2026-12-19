import { describe, expect, it } from 'bun:test';
import {
  authenticateRequest,
  buildDecoyNodesFromSeed,
  deriveDecoySeed,
  emitDecoySubscription,
  timingSafeEqual,
  waitForResponseFloor,
} from './security';

describe('security (auth, timing floor, rotating decoy)', () => {
  it('timingSafeEqual matches identical strings and rejects mismatches', async () => {
    expect(await timingSafeEqual('secret-123', 'secret-123')).toBe(true);
    expect(await timingSafeEqual('secret-123', 'secret-124')).toBe(false);
    expect(await timingSafeEqual('secret', 'secret-longer')).toBe(false);
  });

  it('authenticateRequest fails closed when PROXY_TOKEN or password is missing/wrong', async () => {
    expect(await authenticateRequest(new URL('https://w.test/?password=abc'), {})).toBe(false);
    expect(await authenticateRequest(new URL('https://w.test/sub'), { PROXY_TOKEN: 'abc' })).toBe(false);
    expect(await authenticateRequest(new URL('https://w.test/sub?password=no'), { PROXY_TOKEN: 'abc' })).toBe(false);
    expect(await authenticateRequest(new URL('https://w.test/sub?password=abc'), { PROXY_TOKEN: 'abc' })).toBe(true);
  });

  it('produces identical underlying decoy nodes across format switches', async () => {
    const fixedNow = 1_700_000_000_000;
    const clashOut = await emitDecoySubscription({
      format: 'clash',
      client: 'clash-meta',
      password: 'guess-1',
      serverSecret: 'server-secret',
      nowMs: fixedNow,
    });
    const singboxOut = await emitDecoySubscription({
      format: 'singbox',
      client: 'sing-box',
      password: 'guess-1',
      serverSecret: 'server-secret',
      nowMs: fixedNow,
    });

    const clashDoc = Bun.YAML.parse(String(clashOut.body)) as { proxies: Array<{ server: string }> };
    const sbDoc = JSON.parse(String(singboxOut.body)) as { outbounds: Array<{ server?: string }> };

    const clashServers = clashDoc.proxies.map((p) => p.server);
    const sbServers = sbDoc.outbounds.filter((o) => o.server).map((o) => o.server);
    expect(clashServers.length).toBeGreaterThanOrEqual(8);
    expect(sbServers).toEqual(clashServers);
    expect(clashServers.every((s) => !s.endsWith('.example.net') && !s.endsWith('.example.com'))).toBe(true);
  });

  it('varies decoy nodes across passwords, time buckets, and server secrets', async () => {
    const base = { serverSecret: 'secret-A', password: 'pw1', nowMs: 3_600_000 * 10, rotateMs: 3_600_000 };
    const nBase = buildDecoyNodesFromSeed(await deriveDecoySeed(base));
    const nDiffPw = buildDecoyNodesFromSeed(await deriveDecoySeed({ ...base, password: 'pw2' }));
    const nNextBucket = buildDecoyNodesFromSeed(
      await deriveDecoySeed({ ...base, nowMs: base.nowMs + 3_600_000 }),
    );
    const nDiffSecret = buildDecoyNodesFromSeed(
      await deriveDecoySeed({ ...base, serverSecret: 'secret-B' }),
    );

    expect(nDiffPw.map((n) => n.hostname)).not.toEqual(nBase.map((n) => n.hostname));
    expect(nNextBucket.map((n) => n.hostname)).not.toEqual(nBase.map((n) => n.hostname));
    expect(nDiffSecret.map((n) => n.hostname)).not.toEqual(nBase.map((n) => n.hostname));
  });

  it('applies include/exclude filters to decoy nodes and pads response floor', async () => {
    const fixedNow = 1_700_000_000_000;
    const allNodes = buildDecoyNodesFromSeed(
      await deriveDecoySeed({ serverSecret: 'sec', password: 'p', nowMs: fixedNow }),
    );
    const targetName = allNodes[0]!.remark;
    const escaped = targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const filtered = await emitDecoySubscription({
      format: 'clash',
      client: 'clash-meta',
      password: 'p',
      include: new RegExp(escaped, 'i'),
      serverSecret: 'sec',
      nowMs: fixedNow,
    });
    const doc = Bun.YAML.parse(String(filtered.body)) as { proxies: Array<{ name: string }> };
    expect(doc.proxies.map((p) => p.name)).toEqual([targetName]);

    const start = Date.now();
    await waitForResponseFloor(start, 60, 0);
    expect(Date.now() - start).toBeGreaterThanOrEqual(55);
  });
});
