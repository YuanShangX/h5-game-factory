import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { projectRoot, localConfiguration } from './local-tools.mjs';

export async function diagnose({ quiet = false } = {}) {
  const { envFile, values } = localConfiguration();
  const checks = [];
  const record = (name, ok, detail, required = true) => checks.push({ name, ok, detail, required });
  record('Node.js', Number(process.versions.node.split('.')[0]) >= 22, process.version);
  record('Environment file', existsSync(envFile), envFile);
  record('Build', existsSync(path.join(projectRoot, 'server/dist/api.js')) && existsSync(path.join(projectRoot, 'web/dist/index.html')), 'Run npm run build');
  let db;
  try {
    const connection = new URL(values.DATABASE_URL || '');
    connection.searchParams.set('connect_timeout', '3');
    connection.searchParams.set('pool_timeout', '3');
    db = new PrismaClient({ datasources: { db: { url: connection.toString() } } });
    await db.$queryRaw`SELECT 1`;
    record('PostgreSQL', true, `${connection.hostname}:${connection.port || 5432}`);
    const tables = await db.$queryRaw`SELECT to_regclass('public."GameTask"')::text AS name`;
    record('Database schema', Boolean(tables[0]?.name), 'Run npm run db:migrate for an empty database');
  } catch (error) {
    // Do not print database URLs or driver errors that may include credentials.
    record('PostgreSQL', false, `Connection/schema unavailable (${error.code || error.name}); check DATABASE_URL and service`);
  } finally { await db?.$disconnect(); }
  let redis;
  try {
    redis = new Redis(values.REDIS_URL || 'redis://127.0.0.1:6379', { lazyConnect: true, connectTimeout: 3000, maxRetriesPerRequest: 1, retryStrategy: () => null, enableOfflineQueue: false });
    redis.on('error', () => {});
    await redis.connect();
    record('Redis', await redis.ping() === 'PONG', 'PING');
  } catch { record('Redis', false, 'Cannot connect; start local Redis / WSL Redis and check REDIS_URL'); }
  finally { redis?.disconnect(); }
  if ((values.AGENT_RUNTIME || 'codex-cli') !== 'simulation') {
    try {
      const { getCliAdapter, probeCli } = await import('../server/dist/cli/index.js');
      const probe = await probeCli(getCliAdapter(values.AGENT_RUNTIME || 'codex-cli'), values.CODEX_CLI_PATH || undefined);
      record('Local Agent CLI', probe.available, probe.version || probe.reason || 'Not found');
    } catch { record('Local Agent CLI', false, 'Adapter unavailable; build the server, install/login to your CLI separately'); }
  } else record('Agent mode', true, 'Explicit simulation; not real game production');
  const py = spawnSync(values.PYTHON_BIN || 'python', ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  record('Python audit tools', py.status === 0, py.status === 0 ? py.stdout.trim() : 'Python 3 is required by original audit scripts', false);
  const pwsh = spawnSync(values.PWSH_BIN || 'pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  record('PowerShell audit tools', pwsh.status === 0, pwsh.status === 0 ? pwsh.stdout.trim() : 'PowerShell 7 is required by original gate scripts', false);
  const browserPaths = [values.H5_HARNESS_BROWSER, values.H5_EDGE_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean);
  const browser = browserPaths.find(candidate => existsSync(candidate));
  record('Browser audit tools', Boolean(browser), browser || 'Configure H5_HARNESS_BROWSER / H5_EDGE_PATH for a local Chromium browser', false);
  record('ImageGen', values.IMAGEGEN_MODE === 'openai' && Boolean(values.IMAGEGEN_API_KEY), 'Images API is separate from CLI login; simulation is labelled explicitly', false);
  const ok = checks.every(check => !check.required || check.ok);
  if (!quiet) {
    for (const check of checks) console.log(`[${check.ok ? 'OK' : check.required ? 'FAIL' : 'INFO'}] ${check.name}: ${check.detail}`);
    console.log(ok ? 'Local platform prerequisites are ready. CLI authentication is only verified by a real CLI request.' : 'Local platform is not ready. Resolve the FAIL items above. No production task was started.');
  }
  return { ok, checks, envFile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes('--help')) console.log('npm run doctor — read-only local database, Redis, build and CLI availability checks. Prefers .env.local, then .env; ENV_FILE overrides.');
  else { const result = await diagnose(); if (!result.ok) process.exitCode = 1; }
}
