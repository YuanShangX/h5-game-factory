import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { config } from "./config.js";

export const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
export const productionQueue = new Queue("h5-game-production", {
  connection: redis,
  defaultJobOptions: {
    attempts: 4,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 86400, count: 10000 },
    removeOnFail: { age: 604800, count: 10000 },
  },
});

export async function publishTaskCancellation(taskId: string, sessionId?: string) {
  await redis.publish("h5-game-production:cancellations", JSON.stringify({ taskId, sessionId }));
}

export async function publishWorkerConcurrency(concurrency: number) {
  const bounded = Math.max(1, Math.min(15, Math.floor(concurrency)));
  await redis.set("h5-game-production:worker-concurrency", String(bounded));
  await redis.publish("h5-game-production:settings", JSON.stringify({ concurrency: bounded }));
}
