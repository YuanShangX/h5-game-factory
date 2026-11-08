import { validateCatalogSelection } from "./catalogs.js";
import { getBridgeStatus } from "./cli-bridge/client.js";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { agentEnvironmentDefaults, config } from "./config.js";
import { prisma } from "./db.js";
import { eligibleIdeas, readIdeasCsv } from "./ideas.js";
import { addLog } from "./logging.js";
import { productionQueue, publishTaskCancellation, publishWorkerConcurrency } from "./queue.js";
import { notifyDashboard } from "./events.js";
import { getAgentRuntimeStatus, getRuntimeProviders, normalizeAgentRuntimeMode, terminateAgentTask } from "./runtime.js";
import { prepareAgentSettingsPatch, selectAgentPreferences } from "./runtime-preferences.js";
import { isDevelopmentComplete, recoverExpiredTask, recoverInterruptedReview } from "./batch-supervisor-state.js";

export class InsufficientIdeasError extends Error {
  constructor(readonly available: number, readonly required: number) { super(`有效创意不足：当前可分配 ${available} 个，需要 ${required} 个。`); }
}

export async function ensureRuntimeRows() {
  await prisma.workflowControl.upsert({ where: { id: 1 }, create: { id: 1, paused: false }, update: {} });
  const setting = await prisma.setting.findUnique({ where: { key: "maxConcurrency" }, select: { value: true } });
  const count = Math.max(1, Math.min(15, Number(setting?.value ?? config.maxConcurrency)));
  await Promise.all(Array.from({ length: count }, (_, index) => index + 1).map((number) => prisma.worker.upsert({ where: { number }, create: { number }, update: {} })));
}

export async function startProduction(requestedBatchSize?: number) {
  await ensureRuntimeRows();
  const settings = await getSettings();
  if (!settings.runtimeConfigured) throw new Error(`CLI 尚不可用：${settings.agentRuntimeWarning}`);
  const batchSize = requestedBatchSize ?? Number(settings.batchSize || config.batchSize);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error("batchSize must be between 1 and 100");
  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  if (control?.paused) throw new Error("工作流处于暂停状态，请先恢复后再启动批次。");
  const sourceIdeas = await readIdeasCsv(config.ideasCsvPath);
  const batch = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(614472190)) AS allocation_lock`;
    const reserved = await tx.ideaReservation.findMany({ select: { ideaId: true } });
    const selected = eligibleIdeas(sourceIdeas, reserved.map((x) => x.ideaId), batchSize);
    if (selected.length < batchSize) throw new InsufficientIdeasError(selected.length, batchSize);
    const previous = await tx.batch.count();
    const code = `Batch-${String(previous + 1).padStart(3, "0")}`;
    const created = await tx.batch.create({ data: { code, targetCount: batchSize } });
    for (let index = 0; index < selected.length; index += 1) {
      const idea = selected[index]!;
      const gameNumber = index + 1;
      const workspace = path.join(config.productionRoot, ".staging", code, `Game-${String(gameNumber).padStart(3, "0")}`);
      const task = await tx.gameTask.create({ data: { batchId: created.id, gameNumber, ideaId: idea.id, ideaDescription: idea.description, workspacePath: workspace } });
      await tx.ideaReservation.create({ data: { ideaId: idea.id, sourcePath: config.ideasCsvPath, batchId: created.id, gameTaskId: task.id } });
    }
    await tx.activityLog.create({ data: { batchId: created.id, category: "allocation", stage: "allocation", message: `按分配器规则锁定 ${batchSize} 个不重复创意；源 CSV 保持不变。`, details: { ideaIds: selected.map((item) => item.id), source: config.ideasCsvPath } } });
    return created;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  const tasks = await prisma.gameTask.findMany({ where: { batchId: batch.id }, orderBy: { gameNumber: "asc" } });
  await enqueuePendingTasks(tasks);
  await addLog({ batchId: batch.id, category: "batch", stage: "queued", message: `${batch.code} 已创建，${tasks.length} 个任务进入队列。` });
  notifyDashboard();
  return { batch, tasks };
}

export async function setWorkflowPaused(paused: boolean) {
  await ensureRuntimeRows();
  await prisma.workflowControl.update({ where: { id: 1 }, data: { paused } });
  if (paused) {
    await productionQueue.pause();
    await prisma.batch.updateMany({ where: { status: "RUNNING" }, data: { status: "PAUSED" } });
    await addLog({ category: "workflow", stage: "pause", message: "工作流已暂停：停止领取新任务；运行中的任务将在安全阶段边界等待。" });
  } else {
    await productionQueue.resume();
    await prisma.batch.updateMany({ where: { status: "PAUSED" }, data: { status: "RUNNING" } });
    const active = await prisma.worker.findMany({ where: { currentTaskId: { not: null } }, select: { currentTaskId: true } });
    const activeIds = active.map((worker) => worker.currentTaskId!).filter(Boolean);
    const paused = await prisma.gameTask.findMany({ where: { status: "PAUSED", batch: { status: "RUNNING" } }, select: { id: true } });
    const parkedIds = paused.map((task) => task.id).filter((id) => !activeIds.includes(id));
    if (parkedIds.length) await prisma.gameTask.updateMany({ where: { id: { in: parkedIds }, status: "PAUSED" }, data: { status: "QUEUED", stage: "requeued" } });
    await addLog({ category: "workflow", stage: "resume", message: "工作流已恢复；暂停中的任务返回队列。" });
    await enqueuePendingTasks();
    await reconcileBatchSupervisors();
  }
  notifyDashboard();
}

export async function retryTask(taskId: string) {
  const task = await prisma.gameTask.findUnique({ where: { id: taskId } });
  if (!task) throw new Error("Task not found");
  if (!["FAILED", "NEEDS_ATTENTION", "CANCELLED", "PAUSED"].includes(task.status)) throw new Error("Only stopped tasks can be retried");
  if (task.interactiveTurnId) throw new Error("请先结束手动会话再重新执行任务。");
  const reviewRetry = task.developedAt !== null;
  const retryClaim = await prisma.gameTask.updateMany({ where: { id: taskId, interactiveTurnId: null, status: task.status }, data: reviewRetry
    ? { status: "READY_FOR_REVIEW", stage: "review_queued", progress: Math.max(task.progress, 72), lastError: null, finishedAt: null, repairAttempts: 0, reviewStatus: null, attempt: { increment: 1 } }
    : { status: "QUEUED", stage: "queued", progress: 0, lastError: null, finishedAt: null, attempt: { increment: 1 } } });
  if (retryClaim.count !== 1) throw new Error("任务已被其他操作占用。");
  await prisma.batch.update({ where: { id: task.batchId }, data: { status: "RUNNING", completedAt: null } });
  if (reviewRetry) {
    await prisma.batch.update({ where: { id: task.batchId }, data: { pipelineStage: "review", supervisorStatus: "waiting", supervisorLastError: null, supervisorOwner: null, supervisorLeaseUntil: null } });
    await enqueueBatchReviewIfReady(task.batchId);
  } else {
    await productionQueue.add("produce-game", { taskId }, { jobId: `${taskId}-retry-${task.attempt + 1}` });
  }
  await addLog({ batchId: task.batchId, taskId, category: "retry", stage: reviewRetry ? "review_queued" : "queued", message: `人工重新执行任务（第 ${task.attempt + 1} 次，${reviewRetry ? "保留已开发成果并回到批次审核" : "重新开发"}）。` });
  notifyDashboard();
  return prisma.gameTask.findUnique({ where: { id: taskId } });
}

export async function queueAssetRegeneration(assetRecordId: string) {
  const asset = await prisma.assetGeneration.findUniqueOrThrow({ where: { id: assetRecordId } });
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: asset.taskId } });
  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  await prisma.$transaction(async (tx) => {
    const batch = await tx.batch.updateMany({ where: { id: task.batchId, supervisorOwner: null, status: { not: "COMPLETED" } }, data: { pipelineStage: "development", supervisorStatus: "waiting", status: control?.paused ? "PAUSED" : "RUNNING" } });
    if (batch.count !== 1) throw new Error("批次正在审核或已经归档，不能同时修改素材。");
    const claimed = await tx.gameTask.updateMany({ where: { id: task.id, interactiveTurnId: null, status: { in: ["READY_FOR_REVIEW", "FAILED", "NEEDS_ATTENTION", "CANCELLED"] } }, data: { status: "QUEUED", stage: "asset_regeneration_queued", regenerateAssetId: asset.id, developedAt: null, reviewStatus: null, lastError: null, finishedAt: null, attempt: 0 } });
    if (claimed.count !== 1) throw new Error("请等待游戏停止运行后重新生成素材；审核通过的游戏不能直接改写。");
  });
  await enqueuePendingTasks([{ id: task.id, workspacePath: task.workspacePath }]);
  await addLog({ taskId: task.id, batchId: task.batchId, category: "imagegen", stage: "asset_regeneration_queued", message: `单张素材 ${asset.assetId} 已进入同一 Worker 队列，由 CLI 重新生成后构建与复审。` });
  return prisma.gameTask.findUniqueOrThrow({ where: { id: task.id } });
}

export async function cancelTask(taskId: string) {
  const task = await prisma.gameTask.findUnique({ where: { id: taskId } });
  if (!task) throw new Error("Task not found");
  if (task.interactiveTurnId) throw new Error("手动会话请使用中断本轮执行。");
  const cancelled = await prisma.gameTask.updateMany({ where: { id: taskId, interactiveTurnId: null, status: { notIn: ["PASSED", "CANCELLED"] } }, data: { status: "CANCELLED", stage: "cancelled", finishedAt: new Date() } });
  if (cancelled.count !== 1) throw new Error("Task cannot be cancelled in its current state");
  terminateAgentTask(taskId, task.sessionId ?? undefined);
  await publishTaskCancellation(taskId, task.sessionId ?? undefined);
  await addLog({ batchId: task.batchId, taskId, category: "task", stage: "cancelled", level: "warn", message: "任务已由用户取消。" });
  await refreshBatchCounts(task.batchId);
  notifyDashboard();
  return prisma.gameTask.findUnique({ where: { id: taskId } });
}

export async function getSettings() {
  const rows = await prisma.setting.findMany();
  const values = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  config.maxConcurrency = Math.max(1, Math.min(15, Number(values.maxConcurrency ?? config.maxConcurrency)));
  config.batchSize = Math.max(1, Number(values.batchSize ?? config.batchSize));
  config.maxRepairs = Math.max(0, Number(values.maxRepairAttempts ?? config.maxRepairs));
  const savedAgentRuntime = values.agentRuntime ?? config.agentMode;
  const preferences = selectAgentPreferences(String(savedAgentRuntime), values, agentEnvironmentDefaults);
  const runtimeStatus = await getAgentRuntimeStatus(savedAgentRuntime, preferences.cliPath);
  let agentRuntime = String(savedAgentRuntime);
  try { agentRuntime = normalizeAgentRuntimeMode(savedAgentRuntime); }
  catch { /* Keep the invalid selection visible; never silently switch to simulation. */ }
  // Do not return historical provider endpoints or arbitrary persisted secrets to the browser.
  const publicKeys = new Set(["batchSize", "maxConcurrency", "maxRepairAttempts", "agentRuntime", "agentModel", "agentReasoningEffort", "agentCliPath", "outputDir", "requestPerMinute", "budgetLimitUsd", "assetProvider", "image2BaseUrl", "image2Model"]);
  let runtimeProviders = getRuntimeProviders().map((provider) => ({ ...provider, available: provider.id === agentRuntime ? runtimeStatus.available : undefined }));
  if (config.agentExecutionMode === "host-bridge") {
    const bridge = await getBridgeStatus();
    const installed = new Map((bridge.host?.providers || []).map((provider) => [provider.id, provider]));
    runtimeProviders = runtimeProviders.map((provider) => ({
      ...provider,
      ...(installed.has(provider.id) ? {
        cliInstalled: installed.get(provider.id)?.cliInstalled ?? false,
        cliVersion: installed.get(provider.id)?.cliVersion,
        cliExecutable: installed.get(provider.id)?.cliExecutable,
      } : {}),
    }));
  }
  if (typeof values.outputDir === "string" && values.outputDir) config.productionRoot = path.resolve(values.outputDir);
  let assetGenerationCheck: { status: string; message: string } = { status: "unverified", message: "尚未验证当前 CLI 的图片能力。" };
  try {
    const proof = JSON.parse(await readFile(path.join(config.logRoot, "cli-image-smoke", "reports", "image-proof.json"), "utf8"));
    if (proof.status === "failed" && String(proof.error).includes("Image generation is not enabled for this group")) assetGenerationCheck = { status: "unavailable", message: "上次实测：当前 CLI 提供方分组未开通图片生成（HTTP 403）。请在现有 CLI 提供方开通能力或切换配置后重测。" };
  } catch { /* An absent smoke report does not prove success or failure. */ }
  return {
    ...Object.fromEntries(Object.entries(values).filter(([key]) => publicKeys.has(key))),
    batchSize: Number(values.batchSize ?? config.batchSize),
    maxConcurrency: config.maxConcurrency,
    maxRepairAttempts: Number(values.maxRepairAttempts ?? config.maxRepairs),
    agentRuntime,
    runtimeMode: runtimeStatus.runtimeMode,
    simulation: runtimeStatus.simulation,
    runtimeStatus,
    runtimeProviders,
    agentConfigured: runtimeStatus.available,
    runtimeConfigured: runtimeStatus.configured,
    agentRuntimeWarning: runtimeStatus.reason,
    agentModel: preferences.model,
    agentReasoningEffort: preferences.reasoningEffort,
    agentCliPath: preferences.cliPath,
    assetProvider: String(values.assetProvider ?? "codex-imagegen"),
    image2BaseUrl: String(values.image2BaseUrl ?? "https://api.openai.com/v1"),
    image2Model: String(values.image2Model ?? "gpt-image-2"),
    image2ApiKeyConfigured: Boolean(values.image2ApiKey),
    assetGeneration: String(values.assetProvider ?? "codex-imagegen"),
    assetGenerationCheck,
    outputDir: config.productionRoot,
    requestPerMinute: Number(values.requestPerMinute ?? config.requestLimit),
    budgetLimitUsd: Number(values.budgetLimitUsd ?? config.budgetLimitUsd),
  };
}

export async function updateSettings(updates: Record<string, unknown>) {
  const allowed = new Set(["batchSize", "maxConcurrency", "maxRepairAttempts", "agentRuntime", "agentModel", "agentReasoningEffort", "agentCliPath", "outputDir", "requestPerMinute", "budgetLimitUsd", "assetProvider", "image2BaseUrl", "image2Model", "image2ApiKey", "clearImage2ApiKey"]);
  // Validate all submitted fields before persisting any of them.
  for (const [key, value] of Object.entries(updates)) {
    if (!allowed.has(key)) throw new Error(`Setting ${key} cannot be modified`);
    if (["agentRuntime", "agentModel", "agentReasoningEffort", "agentCliPath", "outputDir"].includes(key) && (typeof value !== "string" || value.length > 2048 || /[\r\n\0]/.test(value))) throw new Error(`Invalid text value for ${key}`);
    if (key === "agentRuntime") normalizeAgentRuntimeMode(value);
    if (["assetProvider", "image2BaseUrl", "image2Model", "image2ApiKey"].includes(key) && (typeof value !== "string" || value.length > 4096 || /[\r\n\0]/.test(value))) throw new Error(`Invalid text value for ${key}`);
    if (key === "assetProvider" && !["codex-imagegen", "skills-image2"].includes(String(value))) throw new Error("assetProvider must be codex-imagegen or skills-image2");
    if (key === "image2BaseUrl") {
      let parsed: URL;
      try { parsed = new URL(String(value)); } catch { throw new Error("image2BaseUrl must be a valid URL"); }
      const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
      if ((parsed.protocol !== "https:" && !localHttp) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("image2BaseUrl must use HTTPS (HTTP is allowed for localhost) and must not contain credentials, query, or fragment");
    }
    if (key === "image2ApiKey" && String(value).length > 1000) throw new Error("image2ApiKey is too long");
    if (key === "clearImage2ApiKey" && typeof value !== "boolean") throw new Error("clearImage2ApiKey must be boolean");
    if (["batchSize", "maxConcurrency", "maxRepairAttempts", "requestPerMinute"].includes(key) && !Number.isInteger(Number(value))) throw new Error(`Expected integer for ${key}`);
    if (key === "batchSize" && (Number(value) < 1 || Number(value) > 100)) throw new Error("batchSize must be between 1 and 100");
    if (["batchSize", "maxConcurrency", "maxRepairAttempts", "requestPerMinute", "budgetLimitUsd"].includes(key) && (!Number.isFinite(Number(value)) || Number(value) < 0)) throw new Error(`Invalid numeric value for ${key}`);
    if (key === "maxConcurrency" && (Number(value) < 1 || Number(value) > 15)) throw new Error("maxConcurrency must be an integer from 1 to 15");
    if (key === "requestPerMinute" && Number(value) < 1) throw new Error("requestPerMinute must be positive");
  }
  const current = Object.fromEntries((await prisma.setting.findMany()).map((row) => [row.key, row.value]));
  const cleanUpdates = { ...updates };
  delete cleanUpdates.clearImage2ApiKey;
  if (updates.clearImage2ApiKey === true) cleanUpdates.image2ApiKey = "";
  else if (!updates.image2ApiKey) delete cleanUpdates.image2ApiKey;
  const normalized = { ...prepareAgentSettingsPatch(current, cleanUpdates, agentEnvironmentDefaults) };
  for (const key of ["assetProvider", "image2BaseUrl", "image2Model", "image2ApiKey"] as const) {
    if (Object.hasOwn(cleanUpdates, key)) normalized[key] = cleanUpdates[key] as string;
  }
  if (normalized.agentRuntime) await validateCatalogSelection(String(normalized.agentRuntime), String(normalized.agentModel || ""), String(normalized.agentReasoningEffort || ""));
  if (typeof normalized.outputDir === "string") {
    normalized.outputDir = path.resolve(config.projectRoot, normalized.outputDir);
    await mkdir(String(normalized.outputDir), { recursive: true });
  }
  await prisma.$transaction(Object.entries(normalized).map(([key, value]) => prisma.setting.upsert({ where: { key }, create: { key, value: value as Prisma.InputJsonValue }, update: { value: value as Prisma.InputJsonValue } })));
  for (const [key, normalizedValue] of Object.entries(normalized)) {
    if (key === "outputDir" && typeof normalizedValue === "string") {
      const outputDir = path.resolve(config.projectRoot, normalizedValue);
      config.productionRoot = outputDir;
    }
    if (key === "batchSize") config.batchSize = Number(normalizedValue);
    if (key === "maxConcurrency") config.maxConcurrency = Math.max(1, Math.min(15, Number(normalizedValue)));
    if (key === "maxRepairAttempts") config.maxRepairs = Number(normalizedValue);
    if (key === "agentRuntime") config.agentMode = String(normalizedValue);
    if (key === "agentModel") config.agentModel = String(normalizedValue);
    if (key === "agentReasoningEffort") config.agentReasoningEffort = String(normalizedValue);
    if (key === "agentCliPath") config.agentCliPath = String(normalizedValue);
    if (key === "maxConcurrency") {
      await ensureRuntimeRows();
      await publishWorkerConcurrency(config.maxConcurrency);
    }
  }
  notifyDashboard();
  return getSettings();
}

export async function recoverQueuedTasks() {
  await ensureRuntimeRows();
  await prisma.gameTask.updateMany({ where: { status: { in: ["DEVELOPING", "ASSET_GENERATION", "BUILDING"] }, developedAt: null }, data: { status: "QUEUED", stage: "recovered_development", workerNumber: null, updatedAt: new Date() } });
  const interruptedReviews = await prisma.gameTask.findMany({ where: { status: { in: ["AUDITING", "REPAIRING"] }, developedAt: { not: null } }, select: { id: true, status: true } });
  for (const task of interruptedReviews) {
    await prisma.gameTask.updateMany({ where: { id: task.id, status: task.status as never }, data: { status: recoverInterruptedReview(task.status) as never, stage: "review_recovered", workerNumber: null, updatedAt: new Date() } });
  }
  await prisma.worker.updateMany({ data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } });
  const count = await enqueuePendingTasks(await prisma.gameTask.findMany({ where: { status: "QUEUED", batch: { status: "RUNNING" } } }));
  await reconcileBatchSupervisors();
  await addLog({ category: "recovery", stage: "startup", message: `重启恢复完成：补入队列 ${count} 个等待任务。` });
  notifyDashboard();
}

export async function enqueueBatchReviewIfReady(batchId: string) {
  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  if (control?.paused) return false;
  const batch = await prisma.batch.findUnique({ where: { id: batchId }, include: { tasks: { select: { gameNumber: true, status: true, developedAt: true } } } });
  if (!batch || batch.supervisorStatus === "complete" || !isDevelopmentComplete(batch.targetCount, batch.tasks)) return false;
  if (batch.supervisorStatus === "needs_attention" && !batch.tasks.some((task) => ["READY_FOR_REVIEW", "AUDITING", "REPAIRING"].includes(task.status))) return false;
  await prisma.batch.updateMany({
    where: { id: batchId, pipelineStage: "development", supervisorStatus: { not: "complete" } },
    data: { pipelineStage: "review", supervisorStatus: "waiting", supervisorLastError: null },
  });
  const activeStates = ["waiting", "active", "delayed", "paused", "waiting-children", "prioritized"];
  const jobId = `batch-review-${batchId}`;
  const existing = await productionQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (activeStates.includes(state)) return true;
    await existing.remove();
  }
  await productionQueue.add("review-batch", { batchId }, { jobId, attempts: 4, backoff: { type: "exponential", delay: 5000 } });
  return true;
}

export async function reconcileBatchSupervisors() {
  const batches = await prisma.batch.findMany({
    where: { pipelineStage: { in: ["development", "review", "archive"] }, supervisorStatus: { not: "complete" }, status: { in: ["RUNNING", "NEEDS_ATTENTION"] } },
    select: { id: true },
  });
  let enqueued = 0;
  for (const batch of batches) if (await enqueueBatchReviewIfReady(batch.id)) enqueued += 1;
  return enqueued;
}

export async function recoverExpiredTasks() {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - 60_000);
  const activeStatuses = ["DEVELOPING", "ASSET_GENERATION", "BUILDING", "AUDITING", "REPAIRING"] as const;
  const candidates = await prisma.gameTask.findMany({
    where: {
      status: { in: [...activeStatuses] },
      OR: [{ leaseUntil: { lt: now } }, { leaseUntil: null, updatedAt: { lt: staleBefore } }],
    },
    include: { batch: { select: { supervisorLeaseUntil: true } } },
  });
  let recovered = 0;
  for (const task of candidates) {
    const developed = task.developedAt !== null;
    if (developed && task.batch.supervisorLeaseUntil && task.batch.supervisorLeaseUntil >= now) continue;
    const status = recoverExpiredTask(task.status, developed);
    if (status === task.status) continue;
    const update = await prisma.gameTask.updateMany({
      where: { id: task.id, status: task.status, updatedAt: task.updatedAt },
      data: {
        status: status as never,
        stage: developed ? "review_recovered" : "recovered_development",
        workerNumber: null,
        heartbeatAt: null,
        leaseUntil: null,
        finishedAt: null,
        lastError: "执行租约超时；监督器已将任务恢复到最近的持久化阶段。",
      },
    });
    if (update.count !== 1) continue;
    await prisma.worker.updateMany({ where: { currentTaskId: task.id }, data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } });
    if (developed) {
      await prisma.batch.updateMany({
        where: { id: task.batchId, supervisorLeaseUntil: { lt: now } },
        data: { supervisorStatus: "waiting", supervisorOwner: null, supervisorLeaseUntil: null, supervisorLastError: "批次审核租约超时，监督器正在恢复。" },
      });
    }
    await addLog({ batchId: task.batchId, taskId: task.id, category: "recovery", stage: developed ? "review_recovered" : "development_recovered", level: "warn", message: `Game-${String(task.gameNumber).padStart(3, "0")} 执行心跳过期，已恢复到${developed ? "批次审核队列" : "开发队列"}。` });
    recovered += 1;
  }
  if (recovered) notifyDashboard();
  return recovered;
}

export async function enqueuePendingTasks(tasks?: Array<{ id: string; workspacePath: string }>) {
  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  if (control?.paused) return 0;
  const pending = tasks ?? await prisma.gameTask.findMany({ where: { status: "QUEUED", batch: { status: "RUNNING" } }, select: { id: true, workspacePath: true } });
  const activeJobs = await productionQueue.getJobs(["waiting", "active", "delayed", "paused", "waiting-children", "prioritized"], 0, -1);
  const activeTaskIds = new Set(activeJobs.map((job) => String(job.data.taskId)));
  let enqueued = 0;
  for (const task of pending) {
    if (activeTaskIds.has(task.id)) continue;
    await Promise.all(["src", "assets", "build", "reports"].map((directory) => mkdir(path.join(task.workspacePath, directory), { recursive: true })));
    const staleJob = await productionQueue.getJob(task.id);
    if (staleJob) {
      const state = await staleJob.getState();
      if (["waiting", "active", "delayed", "paused", "waiting-children", "prioritized"].includes(state)) continue;
      await staleJob.remove();
    }
    await productionQueue.add("produce-game", { taskId: task.id }, { jobId: task.id });
    activeTaskIds.add(task.id);
    enqueued += 1;
  }
  return enqueued;
}

export async function refreshBatchCounts(batchId: string) {
  const grouped = await prisma.gameTask.groupBy({ by: ["status"], where: { batchId }, _count: { _all: true } });
  const counts = Object.fromEntries(grouped.map((row) => [row.status, row._count._all]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const passed = counts.PASSED ?? 0;
  const failed = (counts.FAILED ?? 0) + (counts.NEEDS_ATTENTION ?? 0) + (counts.CANCELLED ?? 0);
  const terminal = passed + failed === total;
  const batch = await prisma.batch.findUniqueOrThrow({ where: { id: batchId }, select: { code: true, targetCount: true } });
  const hasBatchFiles = await Promise.all(["games-index.csv", "batch-summary.md"].map((file) => access(path.join(config.productionRoot, batch.code, file)).then(() => true, () => false))).then((results) => results.every(Boolean));
  const allPassedAndArchived = passed === batch.targetCount && total === batch.targetCount && hasBatchFiles;
  const archiveRecoveryPending = passed === batch.targetCount && total === batch.targetCount && !hasBatchFiles;
  const status = allPassedAndArchived ? "COMPLETED" : archiveRecoveryPending ? "RUNNING" : terminal ? "NEEDS_ATTENTION" : (await prisma.workflowControl.findUnique({ where: { id: 1 } }))?.paused ? "PAUSED" : "RUNNING";
  const settled = status === "COMPLETED" || status === "NEEDS_ATTENTION";
  await prisma.batch.update({ where: { id: batchId }, data: { completedCount: passed, passedCount: passed, failedCount: failed, status, completedAt: settled ? new Date() : null } });
}

export async function writeGameConfig(taskId: string, content: string) {
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  const target = path.join(task.workspacePath, "game-config.json");
  await writeFile(target, content, "utf8");
  return target;
}
