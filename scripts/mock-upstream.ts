import { base64Encode } from '@subconverter/core';

const SAMPLE_SUB = base64Encode(
  [
    `ss://${base64Encode('aes-256-gcm:demo-pass')}@hk.example.com:8388#HK%20Demo`,
    'trojan://demo-secret@us.example.com:443?sni=us.example.com#US%20Demo',
  ].join('\n'),
);

const port = Number.parseInt(process.env.MOCK_UPSTREAM_PORT ?? '8788', 10);

const server = Bun.serve({
  port,
  hostname: '127.0.0.1',
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/sub') {
      return new Response(SAMPLE_SUB, {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    return new Response('Not Found', { status: 404 });
  },
});

console.log(`Mock upstream listening at http://127.0.0.1:${server.port}/sub`);
