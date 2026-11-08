// Container-only integration: isolated PostgreSQL schema + empty Redis DB 14 + fixture agent.
// This is workflow evidence, not a real model/API test. Production rows and queues stay untouched.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';

if (process.platform === 'win32' || !process.env.DATABASE_URL || !process.env.REDIS_URL) throw new Error('Run this script inside the API container.');
const admin = new PrismaClient();
const schema = `sdk_test_${randomUUID().replaceAll('-', '')}`;
const url = new URL(process.env.DATABASE_URL); url.searchParams.set('schema', schema);
const redisUrl = new URL(process.env.REDIS_URL); redisUrl.pathname = '/14';
const testRedis = new Redis(redisUrl.toString());
assert.equal(await testRedis.dbsize(), 0, 'DB14 must be empty; refusing to modify existing data');
const root = await mkdtemp('/app/logs/sdk-integration-');
process.env.DATABASE_URL = url.toString(); process.env.REDIS_URL = redisUrl.toString();
process.env.AGENT_EXECUTION_MODE = 'host-bridge'; process.env.OUTPUT_DIR = path.join(root, 'batches');
process.env.ENV_FILE = path.join(root, 'absent.env'); process.env.AGENT_MODEL = ''; process.env.AGENT_REASONING_EFFORT = '';
let host, prisma, runtimeRedis;
const checks = [];
try {
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  await promisify(execFile)(process.execPath, ['/app/node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', '/app/server/prisma/schema.prisma'], { env: process.env, timeout: 60000 });
  ({ prisma } = await import('../dist/db.js'));
  const [{ schema: connectedSchema }] = await prisma.$queryRawUnsafe('SELECT current_schema() AS schema');
  assert.equal(connectedSchema, schema, `Refusing to run Session integration against schema ${connectedSchema}; expected ${schema}`);
  ({ redis: runtimeRedis } = await import('../dist/queue.js'));
  const { startBridgeHost } = await import('../dist/cli-bridge/host.js');
  const { queueSessionMessage, executeSessionTurn, getTaskSession, interruptSessionTurn, reconcileSessionTurns } = await import('../dist/sessions.js');
  const { persistSessionEvent } = await import('../dist/session-events.js');
  const { claimTask } = await import('../dist/processor.js');
  const { retryTask } = await import('../dist/production.js');
  const fixture = path.join(root, 'fixture.mjs');
  await writeFile(fixture, `let text='';process.stdin.on('data',c=>text+=c);process.stdin.on('end',()=>{console.log(JSON.stringify({type:'thread.started',thread_id:'12345678-1234-4234-8234-123456789abc'}));if(text.includes('FIXTURE_HANG')){setInterval(()=>{},1000);return;}setTimeout(()=>{console.log(JSON.stringify({type:'item.completed',item:{id:'item_0',type:'agent_message',text:'fixture response'}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));},200);});`);
  host = await startBridgeHost({ redisUrl: redisUrl.toString(), productionRoot: process.env.OUTPUT_DIR, sourceRoot: '/app/source', providerCommands: { 'codex-cli': { command: process.execPath, prefixArgs: [fixture], source: fixture } } });
  await prisma.setting.upsert({ where: { key: 'agentRuntime' }, update: { value: 'codex-cli' }, create: { key: 'agentRuntime', value: 'codex-cli' } });
  await prisma.workflowControl.create({ data: { id: 1, paused: true } });
  await prisma.worker.create({ data: { number: 1, status: 'idle' } });
  const batch = await prisma.batch.create({ data: { code: 'SDK-TEST-ONLY', targetCount: 1, status: 'NEEDS_ATTENTION' } });
  const workspace = path.join(process.env.OUTPUT_DIR, '.staging', batch.code, 'Game-001'); await mkdir(workspace, { recursive: true });
  const task = await prisma.gameTask.create({ data: { batchId: batch.id, gameNumber: 1, ideaId: 'fixture', ideaDescription: 'fixture only', status: 'NEEDS_ATTENTION', workspacePath: workspace } });
  const turn = await queueSessionMessage(task.id, { text: 'fixture test: write no production code' });
  assert.equal(turn.status, 'QUEUED');
  assert.equal((await getTaskSession(task.id)).events[0].role, 'user');
  await assert.rejects(queueSessionMessage(task.id, { text: 'duplicate' }), /已有输入|仍在执行/);
  await assert.rejects(retryTask(task.id), /手动会话/);
  assert.equal(await claimTask(task.id), undefined);
  checks.push('durable input, duplicate rejection, workflow/manual exclusion');
  // Simulate API client disappearing: a fresh handler reads the persisted turn from DB.
  await executeSessionTurn(turn.id);
  const finished = await getTaskSession(task.id);
  assert.equal(finished.turns[0].status, 'COMPLETED');
  assert.equal(finished.task.sessionId, '12345678-1234-4234-8234-123456789abc');
  assert.equal(finished.task.sessionRuntime, 'codex-cli');
  assert.equal(finished.task.interactiveTurnId, null);
  assert.equal(finished.task.status, 'NEEDS_ATTENTION');
  assert.equal(finished.task.developedAt, null);
  assert(finished.events.some(e => e.turnId === turn.id));
  checks.push('persisted turn recovery, session binding, completion does not bypass review');
  const event = { type: 'tool', text: 'fixture output', itemId: 'stable', eventId: 'replay-1', at: new Date().toISOString() };
  await persistSessionEvent(task.id, event); await persistSessionEvent(task.id, event);
  assert.equal(await prisma.sessionEvent.count({ where: { sourceId: 'replay-1' } }), 1);
  const page = await getTaskSession(task.id, finished.events.at(-1).id);
  assert(page.events.every(e => e.id > finished.events.at(-1).id));
  checks.push('event replay deduplication and cursor pagination');
  const resumed = await queueSessionMessage(task.id, { text: 'resume fixture' });
  assert.equal(resumed.sessionId, '12345678-1234-4234-8234-123456789abc'); await executeSessionTurn(resumed.id);
  assert.equal((await getTaskSession(task.id)).task.sessionId, '12345678-1234-4234-8234-123456789abc');
  checks.push('follow-up resumes the bound session');
  const queuedCancel = await queueSessionMessage(task.id, { text: 'cancel before start' });
  await interruptSessionTurn(task.id); await executeSessionTurn(queuedCancel.id);
  assert.equal((await prisma.sessionTurn.findUnique({ where: { id: queuedCancel.id } })).status, 'CANCELLED');
  checks.push('queued input cancellation');
  const hanging = await queueSessionMessage(task.id, { text: 'FIXTURE_HANG' });
  const work = executeSessionTurn(hanging.id);
  for (let n = 0; n < 50; n++) { if ((await testRedis.get(`h5-cli-bridge:task-lock:${task.id}`))) break; await new Promise(r => setTimeout(r, 100)); }
  await interruptSessionTurn(task.id); await work;
  assert.equal((await prisma.sessionTurn.findUnique({ where: { id: hanging.id } })).status, 'CANCELLED');
  checks.push('active input cancellation through Redis');
  await prisma.gameTask.update({ where: { id: task.id }, data: { status: 'DEVELOPING', workerNumber: 1 } });
  await assert.rejects(queueSessionMessage(task.id, { text: 'must reject active workflow' }), /仍在执行/);
  await prisma.gameTask.update({ where: { id: task.id }, data: { status: 'PASSED', workerNumber: null } });
  await prisma.batch.update({ where: { id: batch.id }, data: { status: 'COMPLETED' } });
  await assert.rejects(queueSessionMessage(task.id, { text: 'must reject archived artifact' }), /归档/);
  checks.push('active production and archived output edit protection');
  await reconcileSessionTurns();
  const report = { at: new Date().toISOString(), status: 'PASSED', mode: 'real PostgreSQL/Redis + simulated CLI fixture; not an AI production test', checks };
  await writeFile('/app/logs/sdk-session-integration.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (host) await host.close();
  for (const name of ['h5-session-turns', 'h5-cli-execution', 'h5-game-production']) {
    const q = new Queue(name, { connection: testRedis }); await q.obliterate({ force: true }); await q.close();
  }
  await testRedis.flushdb(); await testRedis.quit();
  if (runtimeRedis) runtimeRedis.disconnect();
  if (prisma) await prisma.$disconnect();
  if (/^sdk_test_[a-f0-9]{32}$/.test(schema)) await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await admin.$disconnect();
  if (path.dirname(root) === '/app/logs' && path.basename(root).startsWith('sdk-integration-')) await rm(root, { recursive: true, force: true });
}
process.exit(0);
