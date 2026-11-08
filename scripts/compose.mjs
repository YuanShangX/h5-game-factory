import { spawn } from 'node:child_process';
import { projectRoot } from './local-tools.mjs';
import { hybridConfiguration, composeArgs } from './hybrid-tools.mjs';
const { envFile } = hybridConfiguration();
const args = process.argv.slice(2);
if (!args.length) args.push('ps');
const child = spawn('docker', composeArgs(envFile, args), { cwd: projectRoot, env: { ...process.env }, windowsHide: true, shell: false, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
