import path from 'node:path';
import { diagnose } from './doctor-native.mjs';
import { projectRoot, localConfiguration, servicePlans, portAvailable, startService, stopProcess } from './local-tools.mjs';
import { startManagedServices } from './start-services.mjs';

if (process.argv.includes('--help')) {
  console.log('npm start — start local API, Worker and Dashboard after prerequisite checks. --check performs checks only. Ctrl+C stops launched processes. No Docker or CLI installation is performed.');
} else {
  if (!process.argv.includes('--check')) startManagedServices();
  const result = await diagnose();
  if (!result.ok) process.exitCode = 1;
  else {
    const { envFile, values } = localConfiguration();
    const plans = servicePlans(projectRoot, values);
    const occupied = [];
    for (const plan of plans) if (plan.port && !await portAvailable(plan.port)) occupied.push(`${plan.name}:${plan.port}`);
    if (occupied.length) { console.error(`Ports already in use: ${occupied.join(', ')}. Stop the old platform process or set PORT / WEB_PORT.`); process.exitCode = 1; }
    else if (process.argv.includes('--check')) console.log('Launch checks passed. No processes or production jobs were started.');
    else {
      // Keep the inherited shell environment; server dotenv is intentionally loaded in the server itself.
      const env = { ...process.env, PROJECT_ROOT: projectRoot, ENV_FILE: envFile, PORT: String(values.PORT || 4000), VITE_API_PROXY_TARGET: `http://127.0.0.1:${values.PORT || 4000}` };
      const children = [];
      let stopping = false;
      const shutdown = (code = 0) => {
        if (stopping) return;
        stopping = true;
        process.exitCode = code;
        for (const child of children) stopProcess(child);
      };
      process.on('SIGINT', () => shutdown());
      process.on('SIGTERM', () => shutdown());
      for (const plan of plans) {
        const child = startService(plan, env, path.join(projectRoot, 'logs/native'));
        children.push(child);
        child.once('error', error => { console.error(`${plan.name}: ${error.message}`); shutdown(1); });
        child.once('exit', code => { if (!stopping) { console.error(`${plan.name} exited (${code}); stopping sibling services.`); shutdown(code || 1); } });
      }
      console.log(`Local Dashboard: http://127.0.0.1:${values.WEB_PORT || 4173}; API: http://127.0.0.1:${values.PORT || 4000}. Logs: logs/native. Existing workflow pause state is preserved.`);
    }
  }
}
