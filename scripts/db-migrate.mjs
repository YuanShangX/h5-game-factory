import { spawn } from 'node:child_process';
import path from 'node:path';
import { projectRoot, localConfiguration } from './local-tools.mjs';

const { values } = localConfiguration();
if (!values.DATABASE_URL) { console.error('DATABASE_URL is required in .env.local (or ENV_FILE).'); process.exitCode = 1; }
else {
  const child = spawn(process.execPath, [path.join(projectRoot, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(projectRoot, 'server/prisma/schema.prisma')], { cwd: projectRoot, env: { ...process.env, DATABASE_URL: values.DATABASE_URL }, stdio: 'inherit', windowsHide: true, shell: false });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
