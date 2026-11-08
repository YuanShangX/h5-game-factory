import { spawn } from 'node:child_process';
import { diagnose } from './doctor.mjs';
import { projectRoot } from './local-tools.mjs';
import { hybridConfiguration, composeArgs } from './hybrid-tools.mjs';
import { runHost } from './run-host.mjs';

if (process.argv.includes('--help')) console.log('npm start: Docker platform + existing local CLI runner. --check performs read-only prerequisites. Ctrl+C stops the local runner; Docker services remain.');
else {
  const checks = await diagnose({ preflight: true });
  if (!checks.ok) process.exitCode = 1;
  else if (process.argv.includes('--check')) console.log('Hybrid launch prerequisites passed. No containers or CLI tasks were started.');
  else {
    const { envFile, values } = hybridConfiguration();
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn('docker', composeArgs(envFile, ['up', '-d', '--build']), { cwd: projectRoot, env: { ...process.env }, windowsHide: true, shell: false, stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    }).catch(error => { console.error(error.message); return 1; });
    if (exitCode) process.exitCode = exitCode;
    else {
      console.log(`Dashboard: http://127.0.0.1:${values.WEB_PORT || 4173}. Starting local CLI runner; existing paused batches remain paused.`);
      try { process.exitCode = await runHost(); }
      catch (error) { console.error(error.message); process.exitCode = 1; }
    }
  }
}
