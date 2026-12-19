import { describe, expect, it } from 'bun:test';
import { parseQuery, resolveRuntimeConfig, resolveUpstreams } from './config';

describe('config (query, env runtime, upstreams)', () => {
  it('applies query defaults and infers format/client pairs', () => {
    const empty = parseQuery(new URLSearchParams());
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.value.format).toBe('clash');
      expect(empty.value.client).toBe('clash-meta');
    }

    const sb = parseQuery(new URLSearchParams('client=sing-box'));
    expect(sb.ok).toBe(true);
    if (sb.ok) {
      expect(sb.value.format).toBe('singbox');
      expect(sb.value.client).toBe('sing-box');
    }

    for (const fmt of ['surge', 'surfboard', 'loon', 'quanx'] as const) {
      const res = parseQuery(new URLSearchParams(`format=${fmt}`));
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.format).toBe(fmt);
        expect(res.value.client).toBe(fmt);
      }
    }
  });

  it('rejects unsupported format and client', () => {
    const res = parseQuery(new URLSearchParams('format=invalid&client=unknown'));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.map((e) => e.field)).toEqual(['format', 'client']);
    }
  });

  it('resolves env runtime config with graceful defaults on missing or invalid values', () => {
    const defaults = resolveRuntimeConfig({});
    expect(defaults.fetchTimeoutMs).toBe(10_000);
    expect(defaults.minResponseMs).toBe(800);
    expect(defaults.responseJitterMs).toBe(50);

    const malformed = resolveRuntimeConfig({
      INCLUDE: '[unclosed',
      EXCLUDE: '(bad',
      DEFAULT_FETCH_TIMEOUT_MS: '10',
      MIN_RESPONSE_MS: '-5',
    });
    expect(malformed.include).toBeUndefined();
    expect(malformed.exclude).toBeUndefined();
    expect(malformed.fetchTimeoutMs).toBe(10_000);
    expect(malformed.minResponseMs).toBe(800);

    const custom = resolveRuntimeConfig({
      INCLUDE: 'HK|JP',
      EXCLUDE: 'expired',
      DEFAULT_FETCH_TIMEOUT_MS: '5000',
    });
    expect(custom.include?.test('hk node')).toBe(true);
    expect(custom.exclude?.test('EXPIRED')).toBe(true);
    expect(custom.fetchTimeoutMs).toBe(5000);
  });

  it('resolves upstreams from UPSTREAM_* and UPSTREAMS env vars', () => {
    const fromPrefix = resolveUpstreams({
      UPSTREAM_PRIMARY: 'https://a.test/sub',
      UPSTREAM_BACKUP: 'https://b.test/sub',
      UPSTREAM_INVALID: 'not-a-url',
    });
    expect(fromPrefix.map((u) => [u.id, u.url])).toEqual([
      ['primary', 'https://a.test/sub'],
      ['backup', 'https://b.test/sub'],
    ]);

    const fromList = resolveUpstreams({
      UPSTREAMS: 'one=https://one.test/sub,https://two.test/sub',
    });
    expect(fromList.map((u) => [u.id, u.url])).toEqual([
      ['one', 'https://one.test/sub'],
      ['upstream-2', 'https://two.test/sub'],
    ]);

    const fromJson = resolveUpstreams({
      UPSTREAMS: JSON.stringify([{ id: 'vip', url: 'https://vip.test/sub', headers: { 'User-Agent': 'clash' } }]),
    });
    expect(fromJson).toHaveLength(1);
    expect(fromJson[0]?.id).toBe('vip');
    expect(fromJson[0]?.headers?.['User-Agent']).toBe('clash');
  });
});
