import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectRoot, startService, stopProcess } from './local-tools.mjs';
import { hybridConfiguration, hostEnvironment } from './hybrid-tools.mjs';

export async function runHost() {
  const entry = path.join(projectRoot, 'server/dist/cli-bridge/host.js');
  if (!existsSync(entry)) throw new Error('Host runner is not built. Run npm run build first.');
  const { values } = hybridConfiguration();
  const child = startService({ name: 'cli-runner', args: [entry], cwd: projectRoot }, hostEnvironment(values), path.join(projectRoot, 'logs/hybrid'));
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping local CLI runner. Docker services and persistent data remain; runner heartbeat will become offline.');
    stopProcess(child);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => resolve(stopping ? 0 : code ?? 1));
    });
  } finally { process.removeListener('SIGINT', shutdown); process.removeListener('SIGTERM', shutdown); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.exitCode = await runHost(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
