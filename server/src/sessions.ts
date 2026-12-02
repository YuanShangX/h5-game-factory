import path from "node:path";
import { mkdir } from "node:fs/promises";
import { Queue, Worker } from "bullmq";
import { prisma } from "./db.js";
import { config, cliInheritedEnvironment, agentEnvironmentDefaults } from "./config.js";
import { redis } from "./queue.js";
import { executeBridge, cancelBridgeTask } from "./cli-bridge/client.js";
import { getAgentCatalogs, validateCatalogSelection } from "./catalogs.js";
import { selectAgentPreferences } from "./runtime-preferences.js";
import { normalizeAgentRuntimeMode } from "./runtime.js";
import { persistSessionEvent } from "./session-events.js";
import { runSdk, terminateSdkTask } from "./sdk/runner.js";
import { addLog } from "./logging.js";
import { acquireApiCall } from "./rate-limit.js";
import { notifyDashboard } from "./events.js";
import { bridgeRedis } from "./cli-bridge/connection.js";
import { buildPrompt } from "./agent-prompt.js";

export const SESSION_QUEUE = "h5-session-turns";
const queue = new Queue(SESSION_QUEUE, { connection: redis });
const stoppedStatuses = ["NEEDS_ATTENTION", "FAILED", "CANCELLED", "PAUSED", "QUEUED", "READY_FOR_REVIEW", "PASSED"];
export async function getTaskSession(taskId: string, after = 0) {
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId }, include: { batch: { select: { code: true, status: true } } } });
  const [events, turns, catalogs] = await Promise.all([
    prisma.sessionEvent.findMany({ where: { taskId, id: { gt: after } }, orderBy: { id: "asc" }, take: 500 }),
    prisma.sessionTurn.findMany({ where: { taskId }, orderBy: { createdAt: "desc" }, take: 30 }),
    getAgentCatalogs(),
  ]);
  const savedProvider = await prisma.setting.findUnique({ where: { key: "agentRuntime" } });
  const provider = catalogs.providers.find((item) => item.id === (task.sessionRuntime || savedProvider?.value || config.agentMode));
  return { task, events, turns, activeTurn: turns.find((turn) => ["QUEUED", "RUNNING", "CANCELLING"].includes(turn.status)), provider,
    capabilities: { ...(provider && "capabilities" in provider ? provider.capabilities as object : {}),
      send: config.agentExecutionMode === "host-bridge" && task.batch.status !== "COMPLETED", midTurnSteering: false },
    nextCursor: events.at(-1)?.id ?? after, hasMore: events.length === 500 };
}

export async function queueSessionMessage(taskId: string, input: { text?: unknown; model?: unknown; reasoningEffort?: unknown }) {
  if (config.agentExecutionMode !== "host-bridge") throw new Error("Session 交互需要 Docker + 本机 SDK Runner 模式，请使用 npm start 启动。");
  if (typeof input.text !== "string" || !input.text.trim() || input.text.length > 40_000) throw new Error("输入内容必须为 1–40000 字符。");
  for (const value of [input.model, input.reasoningEffort]) if (value !== undefined && (typeof value !== "string" || value.length > 256 || /[\r\n\0]/.test(value))) throw new Error("模型参数无效。");
  const settings = Object.fromEntries((await prisma.setting.findMany()).map((row) => [row.key, row.value]));
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  const provider = normalizeAgentRuntimeMode(task.sessionRuntime || settings.agentRuntime || config.agentMode);
  if (provider === "simulation") throw new Error("模拟工作流不提供真实 Agent 对话；请先选择并连接 SDK。");
  const preferences = selectAgentPreferences(provider, settings, agentEnvironmentDefaults);
  const model = input.model === undefined ? preferences.model : input.model as string;
  const reasoningEffort = input.reasoningEffort === undefined ? preferences.reasoningEffort : input.reasoningEffort as string;
  await validateCatalogSelection(provider, model, reasoningEffort);
  const catalog = (await getAgentCatalogs()).providers.find((item) => item.id === provider);
  if (!catalog?.available) throw new Error(catalog?.reason || "本机 SDK Runner 不可用。");
  if (!model && "catalogError" in catalog && catalog.catalogError && !catalog.models.length) throw new Error(catalog.catalogError);
  const turn = await prisma.$transaction(async (tx) => {
    // Lock batch first, the same order used by review coordination. No edits to archived outputs.
    const batch = await tx.batch.updateMany({ where: { id: task.batchId, status: { not: "COMPLETED" }, supervisorOwner: null }, data: { completedAt: null } });
    if (!batch.count) throw new Error("批次正在审核或已归档；请先暂停并等待审核停止。");
    const current = await tx.gameTask.findUniqueOrThrow({ where: { id: taskId } });
    if (!stoppedStatuses.includes(current.status) || current.workerNumber !== null || current.interactiveTurnId) throw new Error("该任务仍在执行或已有输入排队。请先暂停并等待任务释放，或取消当前任务后继续会话。");
    const row = await tx.sessionTurn.create({ data: { taskId, provider, sessionId: current.sessionRuntime ? current.sessionId : null, prompt: input.text as string, model: model || null, reasoningEffort: reasoningEffort || null } });
    const hadPlayableBuild = current.developedAt !== null;
    const claimed = await tx.gameTask.updateMany({ where: { id: taskId, status: current.status, interactiveTurnId: null, workerNumber: null }, data: {
      interactiveTurnId: row.id, status: "NEEDS_ATTENTION", stage: "session_input_queued", developedAt: null,
      rebuildRequested: hadPlayableBuild, rerunMode: hadPlayableBuild ? "audit_only" : null,
      reviewStatus: null, lastError: null, progress: Math.min(current.progress, 60), finishedAt: null,
    } });
    if (!claimed.count) throw new Error("任务已被其他执行器领取，请重试。");
    await tx.batch.update({ where: { id: task.batchId }, data: { status: "NEEDS_ATTENTION", pipelineStage: "development", supervisorStatus: "waiting" } });
    return row;
  });
  await persistSessionEvent(taskId, { type: "message", role: "user", text: turn.prompt, at: turn.createdAt.toISOString(), turnId: turn.id, itemId: turn.id, eventId: `input-${turn.id}` });
  await enqueueTurn(turn.id);
  await addLog({ taskId, batchId: task.batchId, category: "session", stage: "session_input_queued", message: "手动输入已持久化并排队；完成后需重新执行构建和审核。" });
  return turn;
}

async function enqueueTurn(id: string) {
  const existing = await queue.getJob(id);
  if (existing) {
    const state = await existing.getState();
    if (state === "failed" || state === "completed") await existing.remove();
    else return;
  }
  await queue.add("session-turn", { turnId: id }, { jobId: id, attempts: 1, removeOnComplete: { age: 86400 }, removeOnFail: { age: 604800 } });
}
export async function reconcileSessionTurns() {
  const pending = await prisma.sessionTurn.findMany({ where: { status: { in: ["QUEUED", "RUNNING", "CANCELLING"] } } });
  for (const turn of pending) {
    if (turn.status === "CANCELLING") {
      await cancelBridgeTask(turn.taskId, undefined, turn.id);
      const job = await queue.getJob(turn.id);
      if (job && await job.getState() === "active") continue;
      await finishTurn(turn.id, turn.taskId, "CANCELLED", "用户取消了本轮执行");
    } else await enqueueTurn(turn.id);
  }
}
async function finishTurn(id: string, taskId: string, status: string, error?: string) {
  const turn = await prisma.sessionTurn.findUnique({ where: { id } });
  await prisma.$transaction(async (tx) => {
    await tx.sessionTurn.update({ where: { id }, data: { status, error: error || null } });
    const released = await tx.gameTask.updateMany({ where: { id: taskId, interactiveTurnId: id }, data: { interactiveTurnId: null, workerNumber: null, stage: "session_stopped", status: "NEEDS_ATTENTION", lastError: error || "手动会话已结束；请重新执行任务以构建、测试和审核。" } });
    if (released.count && turn?.workerNumber) await tx.worker.updateMany({ where: { number: turn.workerNumber, currentTaskId: taskId }, data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } });
  });
  await persistSessionEvent(taskId, { type: status === "FAILED" ? "error" : "status", text: error || "本轮已完成；游戏需要重新构建和审核。", at: new Date().toISOString(), turnId: id, status, eventId: `turn-end-${id}` });
}
export async function interruptSessionTurn(taskId: string) {
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  if (!task.interactiveTurnId) throw new Error("没有手动会话正在执行；生产任务请使用“取消任务”。");
  await prisma.sessionTurn.updateMany({ where: { id: task.interactiveTurnId, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "CANCELLING" } });
  await cancelBridgeTask(taskId, undefined, task.interactiveTurnId);
  const control = bridgeRedis(config.redisUrl);
  await control.publish("h5-session:cancellations", JSON.stringify({ taskId, turnId: task.interactiveTurnId }));
  control.disconnect();
  terminateSdkTask(taskId); notifyDashboard();
  return { interrupted: true };
}

async function waitForSessionWorker(turnId: string, taskId: string): Promise<number | undefined> {
  while (true) {
    const result = await prisma.$transaction(async (tx) => {
      const turn = await tx.sessionTurn.findUnique({ where: { id: turnId } });
      const task = await tx.gameTask.findUnique({ where: { id: taskId } });
      if (!turn || !task || !["QUEUED", "RUNNING"].includes(turn.status) || task.interactiveTurnId !== turnId) return undefined;
      const preferred = turn.workerNumber ? await tx.worker.findUnique({ where: { number: turn.workerNumber } }) : null;
      if (preferred?.status === "running" && preferred.currentTaskId === taskId) return preferred.number;
      const selected = preferred?.status === "idle" ? preferred : await tx.worker.findFirst({ where: { status: "idle" }, orderBy: { number: "asc" } });
      if (!selected) return null;
      const acquired = await tx.worker.updateMany({ where: { number: selected.number, status: "idle" }, data: { status: "running", currentTaskId: taskId, currentStage: "session_running", startedAt: new Date() } });
      if (!acquired.count) return null;
      const turnClaimed = await tx.sessionTurn.updateMany({ where: { id: turnId, status: { in: ["QUEUED", "RUNNING"] }, workerNumber: turn.workerNumber }, data: { workerNumber: selected.number, status: "RUNNING" } });
      const taskClaimed = await tx.gameTask.updateMany({ where: { id: taskId, interactiveTurnId: turnId, workerNumber: task.workerNumber }, data: { workerNumber: selected.number, stage: "session_running" } });
      if (!turnClaimed.count || !taskClaimed.count) throw new Error("Session Worker lease was lost while claiming the game task");
      return selected.number;
    });
    if (result === undefined) return undefined;
    if (result !== null) return result;
    const state = await prisma.sessionTurn.findUnique({ where: { id: turnId }, select: { status: true } });
    if (!state || state.status === "CANCELLING") return undefined;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export async function executeSessionTurn(turnId: string) {
  const turn = await prisma.sessionTurn.findUniqueOrThrow({ where: { id: turnId } });
  if (!["QUEUED", "RUNNING", "CANCELLING"].includes(turn.status)) return;
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: turn.taskId } });
  if (turn.status === "CANCELLING") return finishTurn(turn.id, task.id, "CANCELLED", "用户取消了本轮执行");
  if (task.interactiveTurnId !== turn.id) return finishTurn(turn.id, task.id, "FAILED", "任务不再属于此会话输入");
  const workerNumber = await waitForSessionWorker(turn.id, task.id);
  if (!workerNumber) {
    const latest = await prisma.sessionTurn.findUniqueOrThrow({ where: { id: turn.id } });
    if (latest.status === "CANCELLING") await finishTurn(turn.id, task.id, "CANCELLED", "用户取消了本轮执行");
    return;
  }
  const workspace = path.resolve(task.workspacePath);
  const callbacks = {
    onSessionId: async (sessionId: string) => {
      await prisma.$transaction([
        prisma.sessionTurn.update({ where: { id: turn.id }, data: { sessionId } }),
        prisma.gameTask.update({ where: { id: task.id }, data: { sessionId, sessionRuntime: turn.provider, runtimeMode: turn.provider } }),
      ]);
    },
    onEvent: async (event: import("./cli/types.js").CliEvent) => persistSessionEvent(task.id, { ...event, turnId: turn.id }),
  };
  const prompt = await buildPrompt({
    taskId: task.id,
    ideaId: task.ideaId,
    idea: task.ideaDescription,
    styleIndex: task.styleIndex ?? 0,
    workspace,
    gameSlug: task.gameSlug || undefined,
    renderMode: (task.renderMode === "2d" || task.renderMode === "3d" ? task.renderMode : "auto"),
    stage: "develop",
    sessionId: turn.sessionId || undefined,
  }, turn.prompt);
  const cancellation = new AbortController();
  const cancelMonitor = setInterval(() => {
    void prisma.sessionTurn.findUnique({ where: { id: turn.id }, select: { status: true } }).then((current) => {
      if (!current || current.status === "CANCELLING") cancellation.abort();
    }).catch(() => cancellation.abort());
  }, 250);
  cancelMonitor.unref();
  try {
    await mkdir(workspace, { recursive: true });
    if ((await prisma.sessionTurn.findUniqueOrThrow({ where: { id: turn.id } })).status === "CANCELLING") return finishTurn(turn.id, task.id, "CANCELLED", "用户取消了本轮执行");
    await acquireApiCall(turn.provider);
    if ((await prisma.sessionTurn.findUniqueOrThrow({ where: { id: turn.id } })).status === "CANCELLING") return finishTurn(turn.id, task.id, "CANCELLED", "用户取消了本轮执行");
    const result = config.agentExecutionMode === "host-bridge"
      ? await executeBridge({ taskId: task.id, executionId: turn.id, provider: turn.provider, workspaceRelative: path.relative(config.productionRoot, workspace).split(path.sep).join("/"), operation: "chat", prompt, sessionId: turn.sessionId || undefined, model: turn.model || undefined, reasoningEffort: turn.reasoningEffort || undefined, timeoutMs: config.agentTimeoutMs }, callbacks)
      : await runSdk(turn.provider, { taskId: task.id, workspace, prompt, signal: cancellation.signal, sessionId: turn.sessionId || undefined, model: turn.model || undefined, reasoningEffort: turn.reasoningEffort || undefined, timeoutMs: config.agentTimeoutMs, env: cliInheritedEnvironment, ...callbacks });
    if (!result.completed || result.exitCode !== 0) throw new Error(result.error || result.output || "SDK 未返回完成结果");
    const current = await prisma.sessionTurn.findUniqueOrThrow({ where: { id: turn.id } });
    await finishTurn(turn.id, task.id, current.status === "CANCELLING" ? "CANCELLED" : "COMPLETED");
  } catch (error) {
    const current = await prisma.sessionTurn.findUniqueOrThrow({ where: { id: turn.id } });
    await finishTurn(turn.id, task.id, current.status === "CANCELLING" ? "CANCELLED" : "FAILED", String(error));
  } finally {
    clearInterval(cancelMonitor);
  }
}
export function startSessionWorker() {
  const worker = new Worker(SESSION_QUEUE, (job) => executeSessionTurn(job.data.turnId), { connection: redis, concurrency: config.maxConcurrency, maxStalledCount: 1 });
  worker.on("error", (error) => console.error("session worker error", error.message));
  const cancellations = redis.duplicate();
  void cancellations.subscribe("h5-session:cancellations", "h5-game-production:settings");
  cancellations.on("message", (channel, payload) => {
    try {
      if (channel === "h5-game-production:settings") {
        const event = JSON.parse(payload) as { concurrency?: number };
        if (Number.isInteger(event.concurrency)) worker.concurrency = Math.max(1, Math.min(15, Number(event.concurrency)));
        return;
      }
      const event = JSON.parse(payload) as { taskId?: string };
      if (event.taskId) terminateSdkTask(event.taskId);
    }
    catch { /* Invalid cancellation payloads have no effect. */ }
  });
  return {
    close: async () => { await worker.close(); await cancellations.quit(); },
  };
}
