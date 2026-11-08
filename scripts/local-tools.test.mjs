import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { localConfiguration, servicePlans, portAvailable } from './local-tools.mjs';

test('local config wins over legacy file without injecting its credentials into child environment', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'factory-launcher-'));
  try {
    writeFileSync(path.join(root, '.env'), 'PORT=9000\nOPENAI_BASE_URL=https://legacy.invalid\n');
    writeFileSync(path.join(root, '.env.local'), 'PORT=4001\n');
    const inherited = { PATH: 'local-cli-path' };
    const local = localConfiguration(root, inherited);
    assert.equal(local.values.PORT, '4001');
    assert.equal(local.values.OPENAI_BASE_URL, undefined);
    assert.deepEqual(inherited, { PATH: 'local-cli-path' });
    assert.equal(localConfiguration(root, { ...inherited, PORT: '4002' }).values.PORT, '4002');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('launch plan uses node entrypoints and loopback web binding without shell commands', () => {
  const plans = servicePlans('C:/folder with spaces/factory', { PORT: '4000', WEB_PORT: '4173' });
  assert.equal(plans.length, 3);
  assert.equal(plans[0].args.length, 1);
  assert.ok(plans[2].args.includes('127.0.0.1'));
  assert.ok(plans[2].args.includes('--strictPort'));
  assert.throws(() => servicePlans('.', { PORT: '4000 & other' }));
  assert.throws(() => servicePlans('.', { PORT: '4000', WEB_PORT: '4000' }));
});
test('occupied service ports are detected before starting processes', async () => {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  assert.equal(await portAvailable(port), false);
  await new Promise(resolve => server.close(resolve));
  assert.equal(await portAvailable(port), true);
});
