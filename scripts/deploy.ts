import { unlinkSync, writeFileSync } from 'node:fs';

const KNOWN_KEYS = new Set([
  'PROXY_TOKEN',
  'UPSTREAMS',
  'DECOY_SECRET',
  'INCLUDE',
  'EXCLUDE',
  'DEFAULT_FETCH_TIMEOUT_MS',
  'MIN_RESPONSE_MS',
  'RESPONSE_JITTER_MS',
  'DECOY_ROTATE_MS',
  'DECOY_DOMAINS',
]);

const isSubconvKey = (key: string): boolean =>
  KNOWN_KEYS.has(key) || key.startsWith('UPSTREAM_');

function parseJsonRecord(raw: string | undefined): Record<string, string> {
  if (!raw?.trim()) return {};
  return JSON.parse(raw) as Record<string, string>;
}

const ghSecrets = parseJsonRecord(process.env.ALL_SECRETS);
const ghVars = parseJsonRecord(process.env.ALL_VARS);

const secrets: Record<string, string> = {};
const args = ['wrangler', 'deploy', '--keep-vars'];

const workerName = (ghSecrets.CLOUDFLARE_WORKER_NAME || ghVars.CLOUDFLARE_WORKER_NAME)?.trim();
if (workerName) {
  args.push('--name', workerName);
}

for (const [key, raw] of Object.entries(ghSecrets)) {
  const val = raw?.trim();
  if (val && isSubconvKey(key)) {
    secrets[key] = val;
  }
}

for (const [key, raw] of Object.entries(ghVars)) {
  const val = raw?.trim();
  if (val && isSubconvKey(key) && !(key in secrets)) {
    args.push('--var', `${key}:${val}`);
  }
}

const secretsPath = '.wrangler-deploy-secrets.json';
const hasSecrets = Object.keys(secrets).length > 0;
if (hasSecrets) {
  writeFileSync(secretsPath, JSON.stringify(secrets), { mode: 0o600 });
  args.push('--secrets-file', secretsPath);
}

try {
  const proc = Bun.spawnSync(['bunx', ...args], {
    stdio: ['inherit', 'inherit', 'inherit'],
    env: process.env,
  });
  process.exit(proc.exitCode);
} finally {
  if (hasSecrets) {
    try {
      unlinkSync(secretsPath);
    } catch {
      // ignore cleanup error
    }
  }
}
