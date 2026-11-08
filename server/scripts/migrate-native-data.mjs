// Run only against a restored copy of the old project database after saving pg_dump.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = dotenv.parse(await readFile(path.join(root, '.env.local')));
const db = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
const marker = 'nativeCliMigration';
try {
  if (await db.setting.findUnique({ where: { key: marker } })) throw new Error('Native migration already applied; no changes made.');
  const tasks = await db.gameTask.findMany();
  const assets = await db.assetGeneration.findMany();
  const reservations = await db.ideaReservation.findMany();
  const mapPath = (value) => value?.startsWith('/app/') ? path.join(root, value.slice(5)) : value;
  if (!process.argv.includes('--apply')) {
    console.log(JSON.stringify({ mode: 'preview', tasks: tasks.length, assets: assets.length, action: 'remap /app paths, pause workflow, inherit native CLI options; preserve session history' }));
  } else {
    await db.$transaction(async (tx) => {
      for (const task of tasks) await tx.gameTask.update({ where: { id: task.id }, data: { workspacePath: mapPath(task.workspacePath), artifactPath: mapPath(task.artifactPath) } });
      for (const asset of assets) if (asset.outputPath) await tx.assetGeneration.update({ where: { id: asset.id }, data: { outputPath: mapPath(asset.outputPath) } });
      for (const reservation of reservations) await tx.ideaReservation.update({ where: { ideaId: reservation.ideaId }, data: { sourcePath: mapPath(reservation.sourcePath) } });
      await tx.workflowControl.upsert({ where: { id: 1 }, create: { id: 1, paused: true }, update: { paused: true } });
      await tx.batch.updateMany({ where: { status: 'RUNNING' }, data: { status: 'PAUSED' } });
      // Record old options for traceability without propagating them into local CLI calls.
      const old = await tx.setting.findMany({ where: { key: { in: ['agentRuntime','agentModel','agentBaseUrl','outputDir'] } } });
      await tx.activityLog.create({ data: { category: 'migration', stage: 'native_cli', message: '迁移到本机 CLI；保留旧会话与游戏文件，旧容器会话下次重试建立本机会话。工作流保持暂停。', details: { previousSettings: old, taskCount: tasks.length } } });
      for (const [key, value] of Object.entries({ agentRuntime: 'codex-cli', agentModel: '', agentReasoningEffort: '', agentCliPath: '', outputDir: path.join(root, 'batches'), [marker]: new Date().toISOString() })) {
        await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      }
      await tx.setting.deleteMany({ where: { key: 'agentBaseUrl' } });
    });
    console.log(JSON.stringify({ status: 'migrated', tasks: tasks.length, workflowPaused: true, preservedLegacySessions: true }));
  }
} finally { await db.$disconnect(); }
