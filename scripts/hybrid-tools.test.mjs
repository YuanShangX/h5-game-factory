import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hybridConfiguration, composeArgs, hostEnvironment } from './hybrid-tools.mjs';

test('hybrid reads only its explicit environment file and never legacy credentials', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'factory-hybrid-'));
  try {
    writeFileSync(path.join(root, '.env'), 'OPENAI_BASE_URL=https://legacy.invalid\n');
    writeFileSync(path.join(root, '.env.local'), 'PORT=4555\n');
    writeFileSync(path.join(root, '.env.hybrid'), 'PORT=4000\nCLI_BRIDGE_REDIS_PORT=16379\n');
    const config = hybridConfiguration(root, {});
    assert.equal(config.values.PORT, '4000');
    assert.equal(config.values.OPENAI_BASE_URL, undefined);
    assert.deepEqual(composeArgs(config.envFile, ['config', '-q'], root).slice(-2), ['config', '-q']);
    assert.ok(composeArgs(config.envFile, [], root).includes(config.envFile));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('runner inherits local CLI auth environment while rejecting project provider overrides', () => {
  const inherited = { CODEX_HOME: 'existing-home', OPENAI_API_KEY: 'existing-key', PATH: 'global-path' };
  const env = hostEnvironment({ CODEX_HOME: 'project-home', OPENAI_API_KEY: 'project-key', POSTGRES_PASSWORD: 'db-secret', CLI_BRIDGE_REDIS_PORT: '16379' }, inherited, '/project');
  assert.equal(env.CODEX_HOME, 'existing-home');
  assert.equal(env.OPENAI_API_KEY, 'existing-key');
  assert.equal(env.POSTGRES_PASSWORD, undefined);
  assert.equal(env.CLI_BRIDGE_REDIS_URL, 'redis://127.0.0.1:16379');
  assert.equal(env.PROJECT_ROOT, '/project');
  assert.throws(() => hostEnvironment({ CLI_BRIDGE_REDIS_PORT: 'abc' }, {}));
});
