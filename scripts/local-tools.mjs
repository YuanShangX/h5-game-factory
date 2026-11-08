import { existsSync, readFileSync, createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { spawn } from 'node:child_process';
import dotenv from 'dotenv';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Parse, rather than inject, dotenv: CLI children must inherit the user's original environment.
export function localConfiguration(root = projectRoot, inherited = process.env) {
  const envFile = path.resolve(root, inherited.ENV_FILE || (existsSync(path.join(root, '.env.local')) ? '.env.local' : '.env'));
  const values = existsSync(envFile) ? dotenv.parse(readFileSync(envFile)) : {};
  return { envFile, values: { ...values, ...inherited } };
}

export function servicePlans(root, values) {
  const apiPort = Number(values.PORT || 4000);
  const webPort = Number(values.WEB_PORT || 4173);
  for (const port of [apiPort, webPort]) if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT / WEB_PORT must be a valid TCP port');
  if (apiPort === webPort) throw new Error('PORT and WEB_PORT must differ');
  return [
    { name: 'api', args: [path.join(root, 'server/dist/api.js')], cwd: root, port: apiPort },
    { name: 'worker', args: [path.join(root, 'server/dist/worker.js')], cwd: root },
    { name: 'web', args: [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], cwd: path.join(root, 'web'), port: webPort },
  ];
}

export function portAvailable(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export function stopProcess(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', shell: false });
    killer.on('error', () => child.kill('SIGTERM'));
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 5000);
    timer.unref();
  }
}

export function startService(plan, env, logRoot) {
  mkdirSync(logRoot, { recursive: true });
  const log = createWriteStream(path.join(logRoot, `${plan.name}.log`), { flags: 'a' });
  const child = spawn(process.execPath, plan.args, { cwd: plan.cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  log.write(`\n[${new Date().toISOString()}] ${plan.name} starting\n`);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log.write(chunk); process.stdout.write(`[${plan.name}] ${chunk}`); });
  child.once('close', () => log.end());
  child.once('error', error => { log.end(`\n${error.message}\n`); });
  return child;
}
