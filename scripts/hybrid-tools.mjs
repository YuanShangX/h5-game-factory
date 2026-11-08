import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { projectRoot } from './local-tools.mjs';

export function hybridConfiguration(root = projectRoot, inherited = process.env) {
  const envFile = path.resolve(root, inherited.HYBRID_ENV_FILE || '.env.hybrid');
  const values = existsSync(envFile) ? dotenv.parse(readFileSync(envFile)) : {};
  return { envFile, values: { ...values, ...inherited } };
}
export function composeArgs(envFile, args, root = projectRoot) {
  return ['compose', '--project-directory', root, '--env-file', envFile, '-f', path.join(root, 'docker-compose.yml'), ...args];
}
export function hostEnvironment(values, inherited = process.env, root = projectRoot) {
  const port = Number(values.CLI_BRIDGE_REDIS_PORT || 16379);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CLI_BRIDGE_REDIS_PORT must be a valid TCP port');
  // Deliberately do not merge parsed project dotenv values into the CLI environment.
  return { ...inherited, PROJECT_ROOT: root, CLI_BRIDGE_REDIS_URL: `redis://127.0.0.1:${port}`, OUTPUT_DIR: path.join(root, 'batches'), SOURCE_DIR: path.join(root, 'source') };
}
