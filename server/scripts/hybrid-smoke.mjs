// Run inside the API container. Does not create/resume production batches.
// --real-cli additionally makes one paid CLI request through the host bridge.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Redis } from 'ioredis';
import { config } from '../dist/config.js';
import { executeBridge } from '../dist/cli-bridge/index.js';

assert.equal(config.agentExecutionMode, 'host-bridge');
const base = `http://127.0.0.1:${config.port}/api`;
const get = async route => { const r = await fetch(base + route); assert.equal(r.status, 200); return r.json(); };
const health = await get('/health');
const before = (await get('/settings')).settings;
assert.equal(before.runtimeStatus.execution, 'host-bridge');
assert.equal(before.runtimeStatus.available, true);
assert.equal(before.assetGeneration, 'cli-integrated');
assert.equal('agentBaseUrl' in before, false);
assert.equal('imageGenMode' in before, false);
const initialTasks = (await get('/tasks')).tasks.map(task => [task.id, task.status]);
const bad = await fetch(base + '/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentModel: '__must_not_save__', maxConcurrency: 4 }) });
assert.equal(bad.status, 400);
assert.equal((await get('/settings')).settings.agentModel, before.agentModel);
const save = await fetch(base + '/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentModel: before.agentModel, agentReasoningEffort: before.agentReasoningEffort }) });
assert.equal(save.status, 200);

const abort = new AbortController();
const timeout = setTimeout(() => abort.abort(), 8000);
const stream = await fetch(base + '/events', { signal: abort.signal });
const reader = stream.body.getReader();
await reader.read(); // subscribed before publishing from a separate Redis connection
const redis = new Redis(config.redisUrl);
const marker = `sse-smoke-${Date.now()}`;
await redis.publish('h5-game-production:dashboard', JSON.stringify({ marker }));
let payload = '';
while (!payload.includes(marker)) {
  const next = await reader.read();
  if (next.done) throw new Error('SSE closed before receiving a cross-process update');
  payload += new TextDecoder().decode(next.value);
}
clearTimeout(timeout); abort.abort(); await redis.quit();
assert.equal((await get('/workers')).workers.length, 3);
assert.deepEqual((await get('/tasks')).tasks.map(task => [task.id, task.status]), initialTasks);
const report = { at: new Date().toISOString(), status: 'PASSED', health: health.status, taskCount: initialTasks.length, checks: ['Docker API', 'host bridge heartbeat', 'CLI-only image configuration', 'atomic settings validation', 'settings persistence', 'Redis-to-SSE cross-process update', 'three worker rows', 'production tasks unchanged'] };
if (process.argv.includes('--real-cli')) {
  const previous = JSON.parse(await readFile(path.join(config.logRoot, 'hybrid-cli-smoke.json'), 'utf8'));
  const relative = previous.workspace;
  await mkdir(path.join(config.productionRoot, relative), { recursive: true });
  const result = await executeBridge({ taskId: previous.taskId, provider: 'codex-cli', workspaceRelative: relative, sessionId: previous.sessionId, operation: 'develop', timeoutMs: 120000, prompt: 'Continue this integration-test session. Write bridge-container-ok.txt with exactly FACTORY_CONTAINER_BRIDGE_OK in the current directory using your shell tool. Do not read other files or contact other services. Reply exactly FACTORY_CONTAINER_BRIDGE_OK.' });
  const artifact = await readFile(path.join(config.productionRoot, relative, 'bridge-container-ok.txt'), 'utf8').catch(() => '');
  assert.equal(result.sessionId, previous.sessionId);
  assert.equal(result.completed, true, result.error);
  assert.equal(artifact.trim(), 'FACTORY_CONTAINER_BRIDGE_OK');
  report.realCli = { status: 'PASSED', sessionId: result.sessionId, artifact, checks: ['Docker client → Docker Redis → Windows CLI', 'resume explicit session', 'Windows file visible in container'] };
}
await writeFile(path.join(config.logRoot, 'hybrid-platform-smoke.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
