import { randomUUID, createHash } from "node:crypto";
import { Queue } from "bullmq";
import { config } from "../config.js";
import { bridgeRedis } from "./connection.js";
import { BRIDGE_CANCELLATIONS, BRIDGE_HEARTBEAT, BRIDGE_QUEUE, cancellationKey, eventStreamKey, taskJobKey, type BridgeCallbacks, type BridgeHeartbeat, type BridgeResult, type BridgeTask } from "./types.js";
import { validateBridgeTask } from "./workspace.js";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function getBridgeStatus(provider?: string, redisUrl = config.redisUrl) {
  const redis = bridgeRedis(redisUrl);
  try {
    const raw = await redis.get(BRIDGE_HEARTBEAT);
    if (!raw) return { available: false, reason: "本机 CLI Bridge 未连接或心跳已过期。" };
    const host = JSON.parse(raw) as BridgeHeartbeat;
    const stale = !host.heartbeatAt || Date.now() - Date.parse(host.heartbeatAt) > 15_000;
    const selected = provider ? host.providers.find((item) => item.id === provider) : undefined;
    return { available: !stale && (!provider || Boolean(selected?.available)), host, provider: selected, reason: stale ? "本机 CLI Bridge 心跳已过期。" : provider && !selected?.available ? selected?.reason || `本机未安装适配器 ${provider}` : undefined };
  } catch (error) { return { available: false, reason: `CLI Bridge 不可用：${String(error)}` }; }
  finally { redis.disconnect(); }
}

export async function cancelBridgeTask(taskId: string, redisUrl = config.redisUrl, executionId?: string) {
  const redis = bridgeRedis(redisUrl);
  try {
    const jobId = executionId ? `cli-turn-${executionId}` : await redis.get(taskJobKey(taskId));
    if (!jobId) return false;
    await redis.set(cancellationKey(jobId), "1", "EX", 86400);
    await redis.publish(BRIDGE_CANCELLATIONS, JSON.stringify({ taskId, jobId }));
    return true;
  } finally { redis.disconnect(); }
}

export async function executeBridge(task: BridgeTask, callbacks: BridgeCallbacks = {}, redisUrl = config.redisUrl): Promise<BridgeResult> {
  validateBridgeTask(task);
  const status = await getBridgeStatus(task.provider, redisUrl);
  if (!status.available) throw new Error(status.reason || "Local CLI Bridge is unavailable");
  const redis = bridgeRedis(redisUrl);
  const queue = new Queue<BridgeTask, BridgeResult>(BRIDGE_QUEUE, { connection: redis });
  let jobId = "";
  let finished = false;
  try {
    const fingerprint = (value: BridgeTask) => createHash("sha256").update(JSON.stringify({ taskId: value.taskId, executionId: value.executionId || "", provider: value.provider, workspaceRelative: value.workspaceRelative, prompt: value.prompt, operation: value.operation || "", model: value.model || "", reasoningEffort: value.reasoningEffort || "", timeoutMs: value.timeoutMs })).digest("hex");
    const previousId = task.executionId ? `cli-turn-${task.executionId}` : await redis.get(taskJobKey(task.taskId));
    let job = previousId ? await queue.getJob(previousId) : undefined;
    if (job && (task.executionId || ["active", "waiting", "delayed", "paused", "prioritized"].includes(await job.getState()))) {
      if (fingerprint(job.data) !== fingerprint(task)) throw new Error("此游戏仍有本机 CLI 执行，请等待完成或取消后重试。");
      const progress = job.progress as { sessionId?: string };
      const existingSession = progress?.sessionId || job.data.sessionId;
      if (task.sessionId && task.sessionId !== existingSession) throw new Error("此游戏已有另一个 CLI 会话执行，不能附加到不同会话。");
    } else {
      jobId = task.executionId ? `cli-turn-${task.executionId}` : `cli-${task.taskId}-${randomUUID()}`;
      job = await queue.add("execute", task, { jobId, attempts: 1, removeOnComplete: task.executionId ? false : { age: 86400, count: 1000 }, removeOnFail: task.executionId ? false : { age: 604800, count: 1000 } });
      await redis.set(taskJobKey(task.taskId), jobId, "EX", Math.ceil(task.timeoutMs / 1000) + 3600);
    }
    jobId = job.id!;
    let cursor = "0-0";
    let sessionId = "";
    const deadline = Date.now() + task.timeoutMs + 60_000;
    const callback = async (action: () => void | Promise<void>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([Promise.resolve().then(action), new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("CLI Bridge callback persistence timed out")), Math.min(task.timeoutMs, 10_000, Math.max(1, deadline - Date.now())));
        })]);
      } finally { if (timer) clearTimeout(timer); }
    };
    const session = async (id: string) => { if (id && id !== sessionId) { await callback(() => callbacks.onSessionId?.(id)); sessionId = id; } };
    while (Date.now() < deadline) {
      const stream = await redis.xrange(eventStreamKey(jobId), `(${cursor}`, "+", "COUNT", 100);
      for (const [id, fields] of stream) {
        cursor = id;
        const event = JSON.parse(fields[fields.indexOf("event") + 1]);
        if (event.type === "session") await session(event.text);
        await callback(() => callbacks.onEvent?.(event));
      }
      const current = await queue.getJob(jobId);
      if (!current) throw new Error("CLI Bridge 作业记录丢失。");
      const progress = current.progress;
      if (progress && typeof progress === "object" && typeof (progress as { sessionId?: unknown }).sessionId === "string") await session((progress as { sessionId: string }).sessionId);
      const state = await current.getState();
      if (state === "completed") {
        if (stream.length === 100) continue; // Drain persisted events before returning the final result.
        const result = current.returnvalue;
        if (!result || typeof result.exitCode !== "number" || typeof result.completed !== "boolean") throw new Error("Invalid CLI Bridge result");
        await session(result.sessionId);
        finished = true;
        return result;
      }
      if (state === "failed") { finished = true; throw new Error(current.failedReason || "Local CLI Bridge execution failed"); }
      if (!await redis.exists(BRIDGE_HEARTBEAT)) throw new Error("本机 CLI Bridge 已离线；任务结果未确认，保留会话后重试。");
      if (!stream.length) await pause(300);
    }
    throw new Error("CLI Bridge execution timed out");
  } finally {
    if (jobId && !finished) {
      await redis.set(cancellationKey(jobId), "1", "EX", 86400).catch(() => undefined);
      await redis.publish(BRIDGE_CANCELLATIONS, JSON.stringify({ taskId: task.taskId, jobId })).catch(() => undefined);
    }
    await queue.close();
    redis.disconnect();
  }
}
