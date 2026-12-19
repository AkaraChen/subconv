# subconv

**中文** | [English](README.en.md)

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflareworkers&logoColor=white)](https://workers.cloudflare.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

部署在 Cloudflare Workers 上的私人代理订阅转换模板。

- **一个好记的地址替代所有机场链接**：配好自定义域名后，手打 `https://sub.example.com/?password=xxx&format=loon` 即可输出 Clash / Mihomo / Surfboard / Loon / Surge / Quantumult X / sing-box 等客户端配置。
- **开箱即用，也方便深度魔改**：核心代码与用户扩展分离，所有自定义过滤、改名、加规则都放在根目录 [`middlewares/`](middlewares/)，方便随时同步上游模板更新。
- **天然适合开源 Fork**：所有密码与机场订阅地址全部放在环境变量 / Secrets，仓库零敏感信息；自带等时轮换诱饵响应，猜密码也不会暴露真假。

## Quick Start

只需 4 步，全程在浏览器里完成部署（无需本地环境）：

1. **Fork 本仓库**到你的 GitHub 账号。
2. **配置 GitHub Secrets**（进入仓库 `Settings → Secrets and variables → Actions → New repository secret`）：
   - `CLOUDFLARE_API_TOKEN`：Cloudflare API Token（使用 `Edit Cloudflare Workers` 模板创建）
   - `CLOUDFLARE_ACCOUNT_ID`：你的 Cloudflare Account ID
   - `PROXY_TOKEN`：你自己设定的访问密码
   - `UPSTREAM_MAIN`：你的机场订阅链接（多个机场可继续加 `UPSTREAM_BACKUP` 等）
3. **触发部署**：打开仓库 `Actions` → 选择 **Deploy to Cloudflare Workers** → 点击 **Run workflow**。
4. **在客户端导入**：将部署完成后的 Worker 地址加上参数导入代理客户端即可：
   ```text
   https://<your-worker>.workers.dev/?password=<PROXY_TOKEN>&format=clash
   ```

---

## 架构与管线

```text
GET /?password=...&format=clash
  │
  ├─ Hono + Valibot 校验参数 & 常量时间鉴权（失败则等时返回同格式 200 诱饵订阅）
  │
  ├─ 1. fetch     FetchContext   → FetchResult      拉取环境变量配置的全部上游
  ├─ 2. convert   ConvertContext → SubscriptionIR   @subconverter/core 解析 + INCLUDE/EXCLUDE 过滤
  └─ 3. emit      EmitContext    → EmitResult       按目标客户端格式序列化输出
```

三段管线采用洋葱模型：每个阶段都支持通过 `registerMiddleware(stage, fn)` 注册多个中间件，按注册顺序进入、逆序退出；不调用 `next()` 直接返回即可短路该阶段（例如缓存命中、自定义解析或自定义输出）。

## 编写自定义 Middleware

所有用户维护的中间件放在根目录 [`middlewares/`](middlewares/)，并在 [`middlewares/index.ts`](middlewares/index.ts) 注册：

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

| Hook 阶段 | 上下文 | 返回值 | 常见用途 |
| --- | --- | --- | --- |
| `fetch` | `FetchContext` | `FetchResult` | 自定义请求头 / UA、KV 或 Cache API 缓存短路、解密上游响应 |
| `convert` | `ConvertContext` | `SubscriptionIR` | 节点过滤、重命名、去重、打标签、自定义解析器 |
| `emit` | `EmitContext` | `EmitResult` | 注入自定义规则或策略组、附加响应头、自定义输出格式 |

## URL 参数

入口：`GET /` 或 `GET /sub` · 健康检查：`GET /health`

| 参数 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `password` | 是 | — | 鉴权密码，匹配 `PROXY_TOKEN` |
| `format` | 否 | 按 `client` 推断，默认 `clash` | `clash` \| `clashr` \| `singbox` \| `surge` \| `surfboard` \| `loon` \| `quanx` \| `quan` \| `mellow` \| `v2ray` \| `mixed` \| `base64` |
| `client` | 否 | 按 `format` 推断，默认 `clash-meta` | `clash` \| `clash-meta` \| `mihomo` \| `stash` \| `clashr` \| `sing-box` \| `surge` \| `surfboard` \| `loon` \| `quanx` \| `quan` \| `mellow` \| `v2ray` \| `raw` |

## 环境变量与 Secrets

所有可选变量均有安全默认值（缺失或格式非法会自动回落，不会报错）。通过 GitHub Actions 部署时，所有项均可直接写在 **GitHub Secrets**（加密同步）或非敏感项写在 **GitHub Variables**；若未在 GitHub 配置，则会保留 Cloudflare Dashboard 上原有的配置。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PROXY_TOKEN` | *（必填 Secret）* | 匹配 `?password=` 的访问密码 |
| `UPSTREAM_<ID>` / `UPSTREAMS` | `[]` | 上游订阅地址，支持 `UPSTREAM_MAIN=https://...`、`id=url,...` 或 JSON 数组，两者自动合并 |
| `INCLUDE` | *（全部保留）* | 保留匹配节点名的正则（忽略大小写） |
| `EXCLUDE` | *（不排除）* | 排除匹配节点名的正则（忽略大小写） |
| `DEFAULT_FETCH_TIMEOUT_MS` | `10000` | 单个上游抓取超时（ms，范围 `500`–`30000`） |
| `MIN_RESPONSE_MS` | `800` | 等时防探测最小响应时间地板（ms） |
| `RESPONSE_JITTER_MS` | `50` | 叠加在时间地板上的随机抖动（ms） |
| `DECOY_SECRET` | `PROXY_TOKEN` | 诱饵节点 HMAC-SHA256 专用密钥 |
| `DECOY_ROTATE_MS` | `3600000` | 诱饵节点轮换周期（ms，默认 1 小时） |
| `DECOY_DOMAINS` | *（自动生成）* | 逗号分隔的自定义诱饵域名池 |
| `CLOUDFLARE_WORKER_NAME` | `subconv` | *（仅 GitHub Actions）* 部署时覆盖 Worker 名称 |

## 本地开发与测试

```bash
bun install
cp .dev.vars.example .dev.vars

# 启动本地 mock 上游（http://127.0.0.1:8788/sub）
bun run mock-upstream

# 另开终端启动 Cloudflare Worker 本地服务（http://127.0.0.1:8787）
bun run dev
```

```bash
bun test           # 运行全部单元测试与 E2E 测试
bun run typecheck  # TypeScript 严格类型检查
bun run deploy     # 手动通过 Wrangler 部署
```

## 目录结构

```text
.
├── middlewares/               # 用户自定义中间件（模板外维护）
│   └── index.ts               # 中间件注册入口
├── src/                       # 模板核心（+ 就近 *.test.ts 单元测试）
│   ├── index.ts               # Worker 入口（11 行）
│   ├── app.ts                 # Hono 路由 + sValidator + 等时调度
│   ├── config.ts              # Valibot 参数校验 + 环境变量与上游解析
│   ├── security.ts            # 常量时间鉴权 + 等时地板 + 轮换诱饵
│   ├── pipeline.ts            # 注册表 + 三段洋葱模型
│   ├── stages.ts              # 默认 fetch / convert / emit 实现
│   └── types.ts               # 类型定义
├── scripts/
│   └── mock-upstream.ts       # 本地开发用 mock 上游
├── test/
│   └── e2e.test.ts            # HTTP 与等时安全端到端测试
└── .github/workflows/
    └── deploy.yml             # workflow_dispatch 一键部署到 Cloudflare Workers
```

## License

[MIT](LICENSE)
