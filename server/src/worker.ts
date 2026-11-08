import { Worker } from "bullmq";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { publishWorkerConcurrency, redis, productionQueue } from "./queue.js";
import { ensureRuntimeRows, enqueuePendingTasks, getSettings, reconcileBatchSupervisors, recoverExpiredTasks, recoverQueuedTasks } from "./production.js";
import { executeBatchReview, executeTask } from "./processor.js";
import { terminateAgentTask } from "./runtime.js";

import { startSessionWorker, reconcileSessionTurns } from "./sessions.js";

await ensureRuntimeRows();
const savedSettings = await getSettings();
const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
// A fresh Redis after a database restore must honor the durable pause switch.
if (control?.paused) await productionQueue.pause();
else await productionQueue.resume();
config.maxConcurrency = Math.max(1, Math.min(15, Number(savedSettings.maxConcurrency || config.maxConcurrency)));
await prisma.worker.updateMany({ data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } });
await recoverQueuedTasks();
const sessionWorker = startSessionWorker();
await reconcileSessionTurns();
const worker = new Worker("h5-game-production", async (job) => {
  if (job.name === "review-batch") await executeBatchReview(String(job.data.batchId));
  else await executeTask(String(job.data.taskId));
}, { connection: redis, concurrency: config.maxConcurrency, limiter: { max: 30, duration: 60_000 } });
await publishWorkerConcurrency(config.maxConcurrency);
const cancellationSubscriber = redis.duplicate();
await cancellationSubscriber.subscribe("h5-game-production:cancellations", "h5-game-production:settings");
cancellationSubscriber.on("message", (channel: string, payload: string) => {
  try {
    const event = JSON.parse(payload) as { taskId?: string; sessionId?: string; concurrency?: number };
    if (channel === "h5-game-production:cancellations" && event.taskId) terminateAgentTask(event.taskId, event.sessionId);
    if (channel === "h5-game-production:settings" && Number.isFinite(event.concurrency)) {
      worker.concurrency = Math.max(1, Math.min(15, Number(event.concurrency)));
      config.maxConcurrency = worker.concurrency;
    }
  } catch (error) {
    console.error("invalid task cancellation message", error);
  }
});

worker.on("failed", (job, error) => console.error("production job failed", job?.id, error));
worker.on("error", (error) => console.error("queue worker error", error));
console.info(`H5 Game Factory worker online; concurrency=${config.maxConcurrency}; runtime=${config.agentMode}`);

const recoveryTimer = setInterval(() => {
  void (async () => {
    await reconcileSessionTurns();
    await recoverExpiredTasks();
    await enqueuePendingTasks();
    await reconcileBatchSupervisors();
  })().catch((error) => console.error("workflow reconciliation failed", error));
}, 15_000);

async function shutdown() {
  clearInterval(recoveryTimer);
  await sessionWorker.close();
  await worker.close();
  await cancellationSubscriber.quit();
  await redis.quit();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
