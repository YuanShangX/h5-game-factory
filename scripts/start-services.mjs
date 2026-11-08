import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { projectRoot } from './local-tools.mjs';

// Optional machine-local service map. Never installs software or initializes a database.
export function startManagedServices() {
  const file = path.join(projectRoot, 'config/local-services.json');
  if (!existsSync(file)) return;
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (config.postgresBin && config.postgresData) {
    const data = path.resolve(projectRoot, config.postgresData);
    if (!existsSync(path.join(data, 'PG_VERSION'))) throw new Error('Configured PostgreSQL cluster is not initialized; refusing to create/replace database data');
    const binary = path.resolve(config.postgresBin, process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl');
    const status = spawnSync(binary, ['-D', data, 'status'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
    if (status.status !== 0) {
      mkdirSync(path.join(projectRoot, 'logs'), { recursive: true });
      const started = spawnSync(binary, ['-D', data, '-l', path.join(projectRoot, 'logs/native-postgres.log'), '-w', 'start'], { windowsHide: true, stdio: 'ignore', timeout: 30000 });
      if (started.status !== 0) throw new Error('Cannot start project PostgreSQL; inspect logs/native-postgres.log');
    }
    console.log('Project PostgreSQL cluster is running.');
  }
  if (config.wslRedisDistribution) {
    if (process.platform !== 'win32') throw new Error('Remove wslRedisDistribution on non-Windows hosts; use your local Redis service');
    const prefix = ['-d', String(config.wslRedisDistribution), '--'];
    const run = args => spawnSync('wsl.exe', [...prefix, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    const ping = run(['redis-cli', '-h', '127.0.0.1', 'ping']);
    if (ping.status !== 0 || !ping.stdout.includes('PONG')) {
      const redisData = String(config.wslRedisData || '/var/lib/h5-game-factory/redis');
      const dir = run(['mkdir', '-p', redisData]);
      if (dir.status !== 0) throw new Error('Cannot create configured WSL Redis data directory');
      const started = run(['redis-server', '--bind', '127.0.0.1', '--protected-mode', 'yes', '--port', '6379', '--daemonize', 'yes', '--appendonly', 'yes', '--dir', redisData, '--pidfile', '/var/run/h5-game-factory-redis.pid', '--logfile', '/var/log/h5-game-factory-redis.log']);
      if (started.status !== 0) throw new Error('Cannot start WSL Redis; install redis-server in the configured WSL distribution');
    }
    console.log('WSL Redis is running on loopback port 6379.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { startManagedServices(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
