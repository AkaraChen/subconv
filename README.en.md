# subconv

[中文](README.md) | **English**

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflareworkers&logoColor=white)](https://workers.cloudflare.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

A personal proxy subscription converter template built for Cloudflare Workers.

- **One memorable URL for all your providers**: Put it behind your own domain and type `https://sub.example.com/?password=xxx&format=loon` to get ready-to-use configs for Clash, Mihomo, Surfboard, Loon, Surge, Quantumult X, sing-box, and more.
- **Clean extension boundary**: Core runtime lives in `src/`; your own filters, rewrites, and rules live in root [`middlewares/`](middlewares/), making upstream template updates painless.
- **Safe to fork publicly**: Every secret and subscription URL lives in environment variables/Secrets (zero sensitive data in git), paired with uniform-time rotating decoy responses that give attackers no status, body, or timing oracle.

## Quick Start

Deploy in 4 steps directly from your browser — no local setup required:

1. **Fork this repository** to your GitHub account.
2. **Add GitHub Secrets** (`Settings → Secrets and variables → Actions → New repository secret`):
   - `CLOUDFLARE_API_TOKEN`: Cloudflare API Token (use the `Edit Cloudflare Workers` template)
   - `CLOUDFLARE_ACCOUNT_ID`: Your Cloudflare Account ID
   - `PROXY_TOKEN`: Your chosen access password
   - `UPSTREAM_MAIN`: Your provider subscription URL (add `UPSTREAM_BACKUP`, etc. for more providers)
3. **Deploy**: Open the **Actions** tab → select **Deploy to Cloudflare Workers** → click **Run workflow**.
4. **Import into your client**:
   ```text
   https://<your-worker>.workers.dev/?password=<PROXY_TOKEN>&format=clash
   ```

---

## Architecture

```text
GET /?password=...&format=clash
  │
  ├─ Hono + Valibot query validation & constant-time auth (invalid paths return uniform-time 200 decoy)
  │
  ├─ 1. fetch     FetchContext   → FetchResult      Fetch all env-configured upstreams
  ├─ 2. convert   ConvertContext → SubscriptionIR   @subconverter/core parsing + env INCLUDE/EXCLUDE
  └─ 3. emit      EmitContext    → EmitResult       Serialize to the requested client format
```

Each stage runs an onion middleware pipeline via `registerMiddleware(stage, fn)`: middlewares enter in registration order and unwind in reverse. Return directly without calling `next()` to short-circuit a stage (e.g. cache hits, custom parsers, or custom emitters).

## Writing Middlewares

Place your custom middlewares in root [`middlewares/`](middlewares/) and register them in [`middlewares/index.ts`](middlewares/index.ts):

```ts
// middlewares/drop-info.ts
import type { ConvertMiddleware } from '../src/types';

export const dropInfoNodes: ConvertMiddleware = async (ctx, next) => {
  const ir = await next();
  return {
    ...ir,
    nodes: ir.nodes.filter((n) => !/剩余流量|到期|官网/.test(n.remark)),
  };
};
```

```ts
// middlewares/index.ts
import { registerMiddleware } from '../src/pipeline';
import { dropInfoNodes } from './drop-info';

registerMiddleware('convert', dropInfoNodes);
```

| Stage | Context | Result | Common Use Cases |
| --- | --- | --- | --- |
| `fetch` | `FetchContext` | `FetchResult` | Custom headers/UA, KV or Cache API short-circuit, decrypt payloads |
| `convert` | `ConvertContext` | `SubscriptionIR` | Filter, rename, dedupe, tag nodes, custom parsers |
| `emit` | `EmitContext` | `EmitResult` | Inject custom rules/groups, add response headers, custom output formats |

## URL Parameters

Endpoint: `GET /` or `GET /sub` · Health check: `GET /health`

| Parameter | Required | Default | Values |
| --- | --- | --- | --- |
| `password` | Yes | — | Must match `PROXY_TOKEN` |
| `format` | No | Inferred from `client` (`clash`) | `clash` \| `clashr` \| `singbox` \| `surge` \| `surfboard` \| `loon` \| `quanx` \| `quan` \| `mellow` \| `v2ray` \| `mixed` \| `base64` |
| `client` | No | Inferred from `format` (`clash-meta`) | `clash` \| `clash-meta` \| `mihomo` \| `stash` \| `clashr` \| `sing-box` \| `surge` \| `surfboard` \| `loon` \| `quanx` \| `quan` \| `mellow` \| `v2ray` \| `raw` |

## Environment Variables & Secrets

All optional variables have graceful defaults (empty or malformed values fall back safely). When deploying via GitHub Actions, any key below can be stored in **GitHub Secrets** (synced encrypted via `--secrets-file`) or non-sensitive ones in **GitHub Variables** (`--var`); anything omitted leaves your existing Cloudflare Dashboard settings untouched.

| Variable | Default | Description |
| --- | --- | --- |
| `PROXY_TOKEN` | *(required secret)* | Shared secret matched against `?password=` |
| `UPSTREAM_<ID>` / `UPSTREAMS` | `[]` | Upstream URLs (`UPSTREAM_MAIN=https://...`, `id=url,...`, or JSON array; both merge automatically) |
| `INCLUDE` | *(keep all)* | Case-insensitive regex to keep matching node names |
| `EXCLUDE` | *(exclude none)* | Case-insensitive regex to drop matching node names |
| `DEFAULT_FETCH_TIMEOUT_MS` | `10000` | Per-upstream fetch timeout in ms (`500`–`30000`) |
| `MIN_RESPONSE_MS` | `800` | Minimum response time floor in ms for uniform-time responses |
| `RESPONSE_JITTER_MS` | `50` | Random jitter (ms) added on top of `MIN_RESPONSE_MS` |
| `DECOY_SECRET` | `PROXY_TOKEN` | Dedicated HMAC-SHA256 key for decoy node derivation |
| `DECOY_ROTATE_MS` | `3600000` | Decoy node rotation period in ms (default 1 hour) |
| `DECOY_DOMAINS` | *(auto-generated)* | Comma-separated custom domains for decoy hostnames |
| `CLOUDFLARE_WORKER_NAME` | `subconv` | *(GitHub Actions only)* Override deployed Worker name |

## Local Development

```bash
bun install
cp .dev.vars.example .dev.vars

# Terminal 1: start local mock upstream (http://127.0.0.1:8788/sub)
bun run mock-upstream

# Terminal 2: start Worker dev server (http://127.0.0.1:8787)
bun run dev
```

```bash
bun test           # Run unit & E2E tests
bun run typecheck  # Strict TypeScript check
bun run deploy     # Manual Wrangler deploy
```

## Project Structure

```text
.
├── middlewares/               # Your custom middlewares (user-maintained)
│   └── index.ts               # Middleware registration entry
├── src/                       # Template core (+ colocated *.test.ts unit tests)
│   ├── index.ts               # Worker entrypoint (11 lines)
│   ├── app.ts                 # Hono app, sValidator query validation, uniform-time dispatch
│   ├── config.ts              # Valibot query schema, env runtime config & upstreams resolver
│   ├── security.ts            # Constant-time auth + uniform-time floor + rotating decoy
│   ├── pipeline.ts            # MiddlewareRegistry + 3-stage onion pipeline
│   ├── stages.ts              # Default fetch / convert / emit implementations
│   └── types.ts               # Shared TypeScript types
├── scripts/
│   └── mock-upstream.ts       # Local fixture server for wrangler dev
├── test/
│   └── e2e.test.ts            # End-to-end HTTP & uniform-time security tests
└── .github/workflows/
    └── deploy.yml             # Manual workflow_dispatch deploy to Cloudflare Workers
```

## License

[MIT](LICENSE)
