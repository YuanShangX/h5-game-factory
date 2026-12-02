import { randomInt, randomUUID } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { recoverExpiredTask, recoverInterruptedReview } from "./batch-supervisor-state.js";
import { validateCatalogSelection } from "./catalogs.js";
import { getBridgeStatus } from "./cli-bridge/client.js";
import { agentEnvironmentDefaults, config } from "./config.js";
import { prisma } from "./db.js";
import { notifyDashboard } from "./events.js";
import { detectLocalBlender } from "./host-media.js";
import { eligibleIdeas, readIdeasCsv } from "./ideas.js";
import { addLog } from "./logging.js";
import { productionQueue, publishTaskCancellation, publishWorkerConcurrency } from "./queue.js";
import { prepareAgentSettingsPatch, selectAgentPreferences } from "./runtime-preferences.js";
import { getAgentRuntimeStatus, getRuntimeProviders, normalizeAgentRuntimeMode, terminateAgentTask } from "./runtime.js";

export class InsufficientIdeasError extends Error {
  constructor(readonly available: number, readonly required: number) {
    super(`有效创意不足：当前可分配 ${available} 个，需要 ${required} 个。`);
  }
}

export type StartProductionInput =
  | number
  | {
      mode?: "auto" | "select" | "custom";
      batchSize?: number;
      ideaIds?: string[];
      customIdeas?: Array<{ title?: string; description: string }>;
      styleIndex?: number | "random" | null;
      renderMode?: "auto" | "2d" | "3d";
    };

export type RerunMode = "full" | "develop_only" | "critic_only" | "audit_only";

export async function ensureRuntimeRows() {
  await prisma.workflowControl.upsert({ where: { id: 1 }, create: { id: 1, paused: false }, update: {} });
  const setting = await prisma.setting.findUnique({ where: { key: "maxConcurrency" }, select: { value: true } });
  const count = Math.max(1, Math.min(15, Number(setting?.value ?? config.maxConcurrency)));
  await Promise.all(
    Array.from({ length: count }, (_, index) => index + 1).map((number) =>
      prisma.worker.upsert({ where: { number }, create: { number }, update: {} }),
    ),
  );
}

export async function startProduction(rawInput?: StartProductionInput) {
  await ensureRuntimeRows();
  const settings = await getSettings();
  if (!settings.runtimeConfigured) throw new Error(`SDK 执行器尚不可用：${settings.agentRuntimeWarning}`);

  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  if (control?.paused) throw new Error("工作流处于暂停状态，请先点击顶栏“恢复队列”后再投产。");

  const opts =
    typeof rawInput === "number"
      ? { mode: "auto" as const, batchSize: rawInput }
      : {
          mode: rawInput?.mode ?? "auto",
          batchSize: rawInput?.batchSize,
          ideaIds: rawInput?.ideaIds,
          customIdeas: rawInput?.customIdeas,
          styleIndex: rawInput?.styleIndex ?? "random",
          renderMode: rawInput?.renderMode ?? "auto",
        };

  const renderMode: "auto" | "2d" | "3d" =
    opts.renderMode === "2d" || opts.renderMode === "3d" ? opts.renderMode : "auto";
  const fixedStyle =
    typeof opts.styleIndex === "number" && Number.isInteger(opts.styleIndex) && opts.styleIndex >= 0 && opts.styleIndex <= 3
      ? opts.styleIndex
      : null;

  const sourceIdeas = opts.mode === "custom" ? [] : await readIdeasCsv(config.ideasCsvPath);

  const batch = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(614472190)) AS allocation_lock`;
      const reserved = await tx.ideaReservation.findMany({ select: { ideaId: true } });
      const reservedSet = new Set(reserved.map((x) => x.ideaId));

      let itemsToCreate: Array<{ ideaId: string; description: string; ideaSource: "csv" | "selected" | "custom"; reserveCsv: boolean }> = [];

      if (opts.mode === "custom") {
        const rawList = Array.isArray(opts.customIdeas) ? opts.customIdeas : [];
        const cleaned = rawList
          .map((item) => {
            const desc = String(item?.description || "").trim();
            const title = String(item?.title || "").trim();
            return {
              description: title && !desc.startsWith(title) ? `${title}：${desc}` : desc,
            };
          })
          .filter((item) => item.description.length >= 4);
        if (cleaned.length < 1 || cleaned.length > 50) {
          throw new Error("自定义创意投产需提供 1–50 条有效玩法描述（每条至少 4 个字符）。");
        }
        itemsToCreate = cleaned.map((item, idx) => ({
          ideaId: `custom-${Date.now().toString(36)}-${idx + 1}`,
          description: item.description.slice(0, 4000),
          ideaSource: "custom",
          reserveCsv: false,
        }));
      } else if (opts.mode === "select") {
        const wantedIds = [...new Set((opts.ideaIds ?? []).map((id) => String(id).trim()).filter(Boolean))];
        if (wantedIds.length < 1 || wantedIds.length > 100) {
          throw new Error("请从创意库勾选 1–100 条创意后再启动生产。");
        }
        const ideaById = new Map(sourceIdeas.map((item) => [item.id, item]));
        for (const id of wantedIds) {
          const found = ideaById.get(id);
          if (!found) throw new Error(`创意库中未找到序号 ${id}。`);
          if (reservedSet.has(id)) throw new Error(`创意 #${id} 已被其他批次预留，请取消勾选后重试。`);
          itemsToCreate.push({
            ideaId: found.id,
            description: found.description,
            ideaSource: "selected",
            reserveCsv: true,
          });
        }
      } else {
        const batchSize = opts.batchSize ?? Number(settings.batchSize || config.batchSize);
        if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
          throw new Error("投产数量必须在 1 到 100 之间。");
        }
        const selected = eligibleIdeas(sourceIdeas, [...reservedSet], batchSize);
        if (selected.length < batchSize) throw new InsufficientIdeasError(selected.length, batchSize);
        itemsToCreate = selected.map((item) => ({
          ideaId: item.id,
          description: item.description,
          ideaSource: "csv",
          reserveCsv: true,
        }));
      }

      const previous = await tx.batch.count();
      const code = `Batch-${String(previous + 1).padStart(3, "0")}`;
      const created = await tx.batch.create({
        data: { code, targetCount: itemsToCreate.length, pipelineStage: "autonomous", supervisorStatus: "autonomous" },
      });

      const styleSeed = randomInt(0, 4);
      for (let index = 0; index < itemsToCreate.length; index += 1) {
        const item = itemsToCreate[index]!;
        const gameNumber = index + 1;
        const slotFolder = `slot-${String(gameNumber).padStart(3, "0")}`;
        const workspace = path.join(config.productionRoot, ".staging", code, slotFolder);
        const assignedStyle = fixedStyle !== null ? fixedStyle : (styleSeed + index) % 4;

        const task = await tx.gameTask.create({
          data: {
            batchId: created.id,
            gameNumber,
            ideaId: item.ideaId,
            ideaDescription: item.description,
            ideaSource: item.ideaSource,
            styleIndex: assignedStyle,
            renderMode,
            workspacePath: workspace,
          },
        });
        if (item.reserveCsv) {
          await tx.ideaReservation.create({
            data: { ideaId: item.ideaId, sourcePath: config.ideasCsvPath, batchId: created.id, gameTaskId: task.id },
          });
        }
      }

      await tx.activityLog.create({
        data: {
          batchId: created.id,
          category: "allocation",
          stage: "allocation",
          message: `已创建 ${code}（模式：${opts.mode}，共 ${itemsToCreate.length} 款独立闭环任务，渲染模式：${renderMode}）。`,
          details: { mode: opts.mode, ideaIds: itemsToCreate.map((item) => item.ideaId), renderMode, styleIndex: fixedStyle ?? "auto-0..3" },
        },
      });
      return created;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  const tasks = await prisma.gameTask.findMany({ where: { batchId: batch.id }, orderBy: { gameNumber: "asc" } });
  await enqueuePendingTasks(tasks);
  await addLog({
    batchId: batch.id,
    category: "batch",
    stage: "queued",
    message: `${batch.code} 已启动：${tasks.length} 款游戏进入单款独立开发与自动审核队列。`,
  });
  notifyDashboard();
  return { batch, tasks };
}

export async function setWorkflowPaused(paused: boolean) {
  await ensureRuntimeRows();
  await prisma.workflowControl.update({ where: { id: 1 }, data: { paused } });
  if (paused) {
    await productionQueue.pause();
    await prisma.batch.updateMany({ where: { status: "RUNNING" }, data: { status: "PAUSED" } });
    await addLog({ category: "workflow", stage: "pause", message: "工作流已暂停：停止领取新任务；正在执行的步骤在安全边界等待。" });
  } else {
    await productionQueue.resume();
    await prisma.batch.updateMany({ where: { status: "PAUSED" }, data: { status: "RUNNING" } });
    const active = await prisma.worker.findMany({ where: { currentTaskId: { not: null } }, select: { currentTaskId: true } });
    const activeIds = active.map((worker) => worker.currentTaskId!).filter(Boolean);
    const pausedTasks = await prisma.gameTask.findMany({
      where: { status: "PAUSED", batch: { status: { in: ["RUNNING", "NEEDS_ATTENTION"] } } },
      select: { id: true },
    });
    const parkedIds = pausedTasks.map((task) => task.id).filter((id) => !activeIds.includes(id));
    if (parkedIds.length) {
      await prisma.gameTask.updateMany({ where: { id: { in: parkedIds }, status: "PAUSED" }, data: { status: "QUEUED", stage: "requeued" } });
    }
    await addLog({ category: "workflow", stage: "resume", message: "工作流已恢复；等待中的任务继续执行。" });
    await enqueuePendingTasks();
    await reconcileBatchSupervisors();
  }
  notifyDashboard();
}

export async function rerunTask(taskId: string, requestedMode?: RerunMode) {
  const task = await prisma.gameTask.findUnique({ where: { id: taskId } });
  if (!task) throw new Error("Task not found");
  if (!["FAILED", "NEEDS_ATTENTION", "CANCELLED", "PAUSED", "READY_FOR_REVIEW", "PASSED"].includes(task.status)) {
    throw new Error("请先暂停或取消正在运行的任务，再触发重跑。");
  }
  if (task.interactiveTurnId) throw new Error("请先结束手动会话再重新执行任务。");

  const inferredMode: RerunMode =
    requestedMode ??
    (task.rerunMode === "audit_only" || task.rerunMode === "critic_only" || task.rerunMode === "develop_only" || task.rerunMode === "full"
      ? task.rerunMode
      : task.developedAt !== null || task.rebuildRequested
        ? "audit_only"
        : "full");

  const progressByMode: Record<RerunMode, number> = {
    full: 0,
    develop_only: 52,
    critic_only: 74,
    audit_only: 84,
  };
  const stageByMode: Record<RerunMode, string> = {
    full: "queued",
    develop_only: "develop_rerun_queued",
    critic_only: "critic_rerun_queued",
    audit_only: "audit_rerun_queued",
  };

  const retryClaim = await prisma.gameTask.updateMany({
    where: { id: taskId, interactiveTurnId: null, status: task.status },
    data: {
      status: "QUEUED",
      stage: stageByMode[inferredMode],
      progress: progressByMode[inferredMode],
      rerunMode: inferredMode,
      rebuildRequested: inferredMode === "audit_only",
      developedAt: inferredMode === "audit_only" ? task.developedAt : null,
      reviewStatus: null,
      lastError: null,
      finishedAt: null,
      repairAttempts: 0,
      attempt: { increment: 1 },
    },
  });
  if (retryClaim.count !== 1) throw new Error("任务已被其他操作占用。");

  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  await prisma.batch.update({
    where: { id: task.batchId },
    data: { status: control?.paused ? "PAUSED" : "RUNNING", completedAt: null },
  });

  await productionQueue.add("produce-game", { taskId }, { jobId: `${taskId}-rerun-${task.attempt + 1}-${randomUUID().slice(0, 6)}` });
  const modeLabel =
    inferredMode === "audit_only"
      ? "仅构建与合规审核"
      : inferredMode === "critic_only"
        ? "抓拍4帧并执行视觉体验精修+审核"
        : inferredMode === "develop_only"
          ? "保留素材重跑换装打磨+截图评审+审核"
          : "六阶段好玩优先全流程重跑";
  await addLog({
    batchId: task.batchId,
    taskId,
    category: "retry",
    stage: stageByMode[inferredMode],
    message: `人工触发任务重跑（第 ${task.attempt + 1} 次 · ${modeLabel}）。`,
  });
  notifyDashboard();
  return prisma.gameTask.findUnique({ where: { id: taskId } });
}

export async function retryTask(taskId: string) {
  return rerunTask(taskId);
}

export async function queueAssetRegeneration(assetRecordId: string) {
  const asset = await prisma.assetGeneration.findUniqueOrThrow({ where: { id: assetRecordId } });
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: asset.taskId } });
  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  await prisma.$transaction(async (tx) => {
    await tx.batch.updateMany({
      where: { id: task.batchId },
      data: { status: control?.paused ? "PAUSED" : "RUNNING", completedAt: null },
    });
    const claimed = await tx.gameTask.updateMany({
      where: {
        id: task.id,
        interactiveTurnId: null,
        status: { in: ["READY_FOR_REVIEW", "FAILED", "NEEDS_ATTENTION", "CANCELLED", "PASSED"] },
      },
      data: {
        status: "QUEUED",
        stage: "asset_regeneration_queued",
        regenerateAssetId: asset.id,
        rerunMode: null,
        rebuildRequested: false,
        developedAt: null,
        reviewStatus: null,
        lastError: null,
        finishedAt: null,
      },
    });
    if (claimed.count !== 1) throw new Error("请等待游戏停止运行后再重生成素材。");
  });
  await enqueuePendingTasks([{ id: task.id, workspacePath: task.workspacePath }]);
  await addLog({
    taskId: task.id,
    batchId: task.batchId,
    category: "imagegen",
    stage: "asset_regeneration_queued",
    message: `单张素材 ${asset.assetId} 已进入队列，重生成并自动裁边后将直接执行单款复审。`,
  });
  notifyDashboard();
  return prisma.gameTask.findUniqueOrThrow({ where: { id: task.id } });
}

export async function cancelTask(taskId: string) {
  const task = await prisma.gameTask.findUnique({ where: { id: taskId } });
  if (!task) throw new Error("Task not found");
  if (task.interactiveTurnId) throw new Error("手动会话请使用“中断本轮执行”。");
  const cancelled = await prisma.gameTask.updateMany({
    where: { id: taskId, interactiveTurnId: null, status: { notIn: ["PASSED", "CANCELLED"] } },
    data: { status: "CANCELLED", stage: "cancelled", workerNumber: null, finishedAt: new Date() },
  });
  if (cancelled.count !== 1) throw new Error("Task cannot be cancelled in its current state");
  terminateAgentTask(taskId, task.sessionId ?? undefined);
  terminateAgentTask(`${taskId}-imagegen`);
  await publishTaskCancellation(taskId, task.sessionId ?? undefined);
  await publishTaskCancellation(`${taskId}-imagegen`);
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
  config.maxRepairs = Math.max(0, Number(values.maxRepairs ?? values.maxRepairAttempts ?? config.maxRepairs));
  if (typeof values.blenderPath === "string") config.blenderPath = values.blenderPath;

  const savedAgentRuntime = values.agentRuntime ?? config.agentMode;
  const preferences = selectAgentPreferences(String(savedAgentRuntime), values, agentEnvironmentDefaults);
  const runtimeStatus = await getAgentRuntimeStatus(savedAgentRuntime, preferences.cliPath);
  let agentRuntime = String(savedAgentRuntime);
  try {
    agentRuntime = normalizeAgentRuntimeMode(savedAgentRuntime);
  } catch {
    /* Keep invalid selection visible */
  }

  const publicKeys = new Set([
    "batchSize",
    "maxConcurrency",
    "maxRepairAttempts",
    "agentRuntime",
    "agentModel",
    "agentReasoningEffort",
    "stageTieredReasoning",
    "agentCliPath",
    "outputDir",
    "requestPerMinute",
    "budgetLimitUsd",
    "assetProvider",
    "image2BaseUrl",
    "image2Model",
    "blenderPath",
  ]);
  let runtimeProviders = getRuntimeProviders().map((provider) => ({
    ...provider,
    available: provider.id === agentRuntime ? runtimeStatus.available : undefined,
  }));
  let blenderStatus: { available: boolean; executable?: string; version?: string; reason?: string } = {
    available: false,
    reason: "尚未检测本机 Blender 状态。",
  };

  if (config.agentExecutionMode === "host-bridge") {
    const bridge = await getBridgeStatus();
    const installed = new Map((bridge.host?.providers || []).map((provider) => [provider.id, provider]));
    runtimeProviders = runtimeProviders.map((provider) => ({
      ...provider,
      ...(installed.has(provider.id)
        ? {
            cliInstalled: installed.get(provider.id)?.cliInstalled ?? false,
            cliVersion: installed.get(provider.id)?.cliVersion,
            cliExecutable: installed.get(provider.id)?.cliExecutable,
          }
        : {}),
    }));
    if (bridge.host?.blender) {
      blenderStatus = bridge.host.blender;
    } else if (config.blenderPath) {
      blenderStatus = { available: true, executable: config.blenderPath, version: "Configured custom path" };
    }
  } else {
    blenderStatus = await detectLocalBlender(config.blenderPath);
  }

  if (typeof values.outputDir === "string" && values.outputDir) config.productionRoot = path.resolve(values.outputDir);
  let assetGenerationCheck: { status: string; message: string } = {
    status: "unverified",
    message: "可在设置抽屉点击“测试生图连通性”验证当前生图配置。",
  };
  try {
    const proof = JSON.parse(await readFile(path.join(config.logRoot, "cli-image-smoke", "reports", "image-proof.json"), "utf8"));
    if (proof.status === "failed" && String(proof.error).includes("Image generation is not enabled for this group") && String(values.assetProvider ?? "codex-imagegen") === "codex-imagegen") {
      assetGenerationCheck = {
        status: "unavailable",
        message: "上次 Codex 内置生图返回 HTTP 403（当前分组未开通）；建议切换到兼容 Image API 并点击连通性测试。",
      };
    }
  } catch {
    /* Optional smoke report */
  }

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
    stageTieredReasoning: values.stageTieredReasoning !== false && values.stageTieredReasoning !== "false",
    agentCliPath: preferences.cliPath,
    assetProvider: String(values.assetProvider ?? "codex-imagegen"),
    image2BaseUrl: String(values.image2BaseUrl ?? "https://api.openai.com/v1"),
    image2Model: String(values.image2Model ?? "gpt-image-1"),
    image2ApiKeyConfigured: Boolean(values.image2ApiKey),
    assetGeneration: String(values.assetProvider ?? "codex-imagegen"),
    assetGenerationCheck,
    blenderPath: String(values.blenderPath ?? config.blenderPath ?? ""),
    blenderStatus,
    outputDir: config.productionRoot,
    requestPerMinute: Number(values.requestPerMinute ?? config.requestLimit),
    budgetLimitUsd: Number(values.budgetLimitUsd ?? config.budgetLimitUsd),
  };
}

export async function updateSettings(updates: Record<string, unknown>) {
  const allowed = new Set([
    "batchSize",
    "maxConcurrency",
    "maxRepairAttempts",
    "agentRuntime",
    "agentModel",
    "agentReasoningEffort",
    "stageTieredReasoning",
    "agentCliPath",
    "outputDir",
    "requestPerMinute",
    "budgetLimitUsd",
    "assetProvider",
    "image2BaseUrl",
    "image2Model",
    "image2ApiKey",
    "clearImage2ApiKey",
    "blenderPath",
  ]);
  for (const [key, value] of Object.entries(updates)) {
    if (!allowed.has(key)) throw new Error(`Setting ${key} cannot be modified`);
    if (key === "stageTieredReasoning" && typeof value !== "boolean") {
      throw new Error("stageTieredReasoning must be a boolean");
    }
    if (
      ["agentRuntime", "agentModel", "agentReasoningEffort", "agentCliPath", "outputDir", "blenderPath"].includes(key) &&
      (typeof value !== "string" || value.length > 2048 || /[\r\n\0]/.test(value))
    ) {
      throw new Error(`Invalid text value for ${key}`);
    }
    if (key === "agentRuntime") normalizeAgentRuntimeMode(value);
    if (
      ["assetProvider", "image2BaseUrl", "image2Model", "image2ApiKey"].includes(key) &&
      (typeof value !== "string" || value.length > 4096 || /[\r\n\0]/.test(value))
    ) {
      throw new Error(`Invalid text value for ${key}`);
    }
    if (key === "assetProvider" && !["codex-imagegen", "skills-image2"].includes(String(value))) {
      throw new Error("assetProvider must be codex-imagegen or skills-image2");
    }
    if (key === "image2BaseUrl" && String(value).trim()) {
      let parsed: URL;
      try {
        parsed = new URL(String(value));
      } catch {
        throw new Error("image2BaseUrl must be a valid URL");
      }
      const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1", "host.docker.internal"].includes(parsed.hostname);
      if ((parsed.protocol !== "https:" && !localHttp) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error("image2BaseUrl must use HTTPS (HTTP allowed for localhost) without credentials/query/fragment");
      }
    }
    if (key === "image2ApiKey" && String(value).length > 1000) throw new Error("image2ApiKey is too long");
    if (key === "clearImage2ApiKey" && typeof value !== "boolean") throw new Error("clearImage2ApiKey must be boolean");
    if (["batchSize", "maxConcurrency", "maxRepairAttempts", "requestPerMinute"].includes(key) && !Number.isInteger(Number(value))) {
      throw new Error(`Expected integer for ${key}`);
    }
    if (key === "batchSize" && (Number(value) < 1 || Number(value) > 100)) throw new Error("batchSize must be between 1 and 100");
    if (
      ["batchSize", "maxConcurrency", "maxRepairAttempts", "requestPerMinute", "budgetLimitUsd"].includes(key) &&
      (!Number.isFinite(Number(value)) || Number(value) < 0)
    ) {
      throw new Error(`Invalid numeric value for ${key}`);
    }
    if (key === "maxConcurrency" && (Number(value) < 1 || Number(value) > 15)) throw new Error("maxConcurrency must be an integer from 1 to 15");
    if (key === "requestPerMinute" && Number(value) < 1) throw new Error("requestPerMinute must be positive");
  }

  const current = Object.fromEntries((await prisma.setting.findMany()).map((row) => [row.key, row.value]));
  const cleanUpdates = { ...updates };
  delete cleanUpdates.clearImage2ApiKey;
  if (updates.clearImage2ApiKey === true) cleanUpdates.image2ApiKey = "";
  else if (!updates.image2ApiKey) delete cleanUpdates.image2ApiKey;

  const normalized: Record<string, unknown> = { ...prepareAgentSettingsPatch(current, cleanUpdates, agentEnvironmentDefaults) };
  for (const key of ["assetProvider", "image2BaseUrl", "image2Model", "image2ApiKey", "blenderPath"] as const) {
    if (Object.hasOwn(cleanUpdates, key)) normalized[key] = cleanUpdates[key] as string;
  }
  if (normalized.agentRuntime) {
    await validateCatalogSelection(
      String(normalized.agentRuntime),
      String(normalized.agentModel || ""),
      String(normalized.agentReasoningEffort || ""),
    );
  }
  if (typeof normalized.outputDir === "string") {
    normalized.outputDir = path.resolve(config.projectRoot, normalized.outputDir);
    await mkdir(String(normalized.outputDir), { recursive: true });
  }

  await prisma.$transaction(
    Object.entries(normalized).map(([key, value]) =>
      prisma.setting.upsert({
        where: { key },
        create: { key, value: value as Prisma.InputJsonValue },
        update: { value: value as Prisma.InputJsonValue },
      }),
    ),
  );

  for (const [key, normalizedValue] of Object.entries(normalized)) {
    if (key === "outputDir" && typeof normalizedValue === "string") {
      config.productionRoot = path.resolve(config.projectRoot, normalizedValue);
    }
    if (key === "batchSize") config.batchSize = Number(normalizedValue);
    if (key === "maxConcurrency") config.maxConcurrency = Math.max(1, Math.min(15, Number(normalizedValue)));
    if (key === "maxRepairAttempts") config.maxRepairs = Number(normalizedValue);
    if (key === "agentRuntime") config.agentMode = String(normalizedValue);
    if (key === "agentModel") config.agentModel = String(normalizedValue);
    if (key === "agentReasoningEffort") config.agentReasoningEffort = String(normalizedValue);
    if (key === "agentCliPath") config.agentCliPath = String(normalizedValue);
    if (key === "blenderPath") config.blenderPath = String(normalizedValue);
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
  await prisma.gameTask.updateMany({
    where: { status: { in: ["DEVELOPING", "ASSET_GENERATION", "BUILDING"] }, developedAt: null },
    data: { status: "QUEUED", stage: "recovered_development", workerNumber: null, updatedAt: new Date() },
  });
  const interruptedReviews = await prisma.gameTask.findMany({
    where: { status: { in: ["AUDITING", "REPAIRING", "READY_FOR_REVIEW"] } },
    select: { id: true, status: true },
  });
  for (const task of interruptedReviews) {
    const recovered = recoverInterruptedReview(task.status);
    await prisma.gameTask.updateMany({
      where: { id: task.id, status: task.status as never },
      data: {
        status: "QUEUED",
        stage: "audit_rerun_queued",
        rerunMode: "audit_only",
        rebuildRequested: true,
        workerNumber: null,
        updatedAt: new Date(),
      },
    });
    void recovered;
  }
  await prisma.worker.updateMany({ data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } });
  const count = await enqueuePendingTasks(
    await prisma.gameTask.findMany({ where: { status: "QUEUED", batch: { status: { in: ["RUNNING", "NEEDS_ATTENTION"] } } } }),
  );
  await addLog({ category: "recovery", stage: "startup", message: `重启恢复完成：补入单款独立执行队列 ${count} 个任务。` });
  notifyDashboard();
}

export async function enqueueBatchReviewIfReady(_batchId: string) {
  // Per-game autonomous pipeline runs audit & repair immediately per task without batch-wide barrier.
  return false;
}

export async function reconcileBatchSupervisors() {
  const readyLegacy = await prisma.gameTask.findMany({
    where: { status: "READY_FOR_REVIEW", batch: { status: { in: ["RUNNING", "NEEDS_ATTENTION"] } } },
    select: { id: true, workspacePath: true },
  });
  if (!readyLegacy.length) return 0;
  for (const t of readyLegacy) {
    await prisma.gameTask.updateMany({
      where: { id: t.id, status: "READY_FOR_REVIEW" },
      data: { status: "QUEUED", stage: "audit_rerun_queued", rerunMode: "audit_only", rebuildRequested: true },
    });
  }
  return enqueuePendingTasks(readyLegacy);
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
  });
  let recovered = 0;
  for (const task of candidates) {
    const developed = task.developedAt !== null;
    const nextStatus = recoverExpiredTask(task.status, developed);
    if (nextStatus === task.status) continue;
    const isAuditResume = nextStatus === "READY_FOR_REVIEW";
    const update = await prisma.gameTask.updateMany({
      where: { id: task.id, status: task.status, updatedAt: task.updatedAt },
      data: {
        status: "QUEUED",
        stage: isAuditResume ? "audit_rerun_queued" : "recovered_development",
        rerunMode: isAuditResume ? "audit_only" : task.rerunMode,
        rebuildRequested: isAuditResume,
        workerNumber: null,
        heartbeatAt: null,
        leaseUntil: null,
        finishedAt: null,
        lastError: "执行租约超时；已自动恢复至最近持久化阶段重新排队。",
      },
    });
    if (update.count !== 1) continue;
    await prisma.worker.updateMany({
      where: { currentTaskId: task.id },
      data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null },
    });
    await addLog({
      batchId: task.batchId,
      taskId: task.id,
      category: "recovery",
      stage: isAuditResume ? "review_recovered" : "development_recovered",
      level: "warn",
      message: `Game-${String(task.gameNumber).padStart(3, "0")} 心跳过期，已自动恢复入队。`,
    });
    recovered += 1;
  }
  if (recovered) notifyDashboard();
  return recovered;
}

export async function enqueuePendingTasks(tasks?: Array<{ id: string; workspacePath: string }>) {
  const control = await prisma.workflowControl.findUnique({ where: { id: 1 } });
  if (control?.paused) return 0;
  const pending =
    tasks ??
    (await prisma.gameTask.findMany({
      where: { status: "QUEUED", batch: { status: { in: ["RUNNING", "NEEDS_ATTENTION"] } } },
      select: { id: true, workspacePath: true },
    }));
  const activeJobs = await productionQueue.getJobs(["waiting", "active", "delayed", "paused", "waiting-children", "prioritized"], 0, -1);
  const activeTaskIds = new Set(activeJobs.map((job) => String(job.data.taskId)));
  let enqueued = 0;
  for (const task of pending) {
    if (activeTaskIds.has(task.id)) continue;
    await Promise.all([
      mkdir(path.join(task.workspacePath, "work"), { recursive: true }),
      mkdir(path.join(task.workspacePath, "logs"), { recursive: true }),
      mkdir(path.join(task.workspacePath, "reports", "sessions"), { recursive: true }),
    ]);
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
  const terminal = total > 0 && passed + failed === total;
  const batch = await prisma.batch.findUniqueOrThrow({ where: { id: batchId }, select: { code: true, targetCount: true } });
  const hasBatchFiles = await Promise.all(
    ["games-index.csv", "batch-summary.md"].map((file) =>
      access(path.join(config.productionRoot, batch.code, file)).then(() => true, () => false),
    ),
  ).then((results) => results.every(Boolean));
  const allPassed = total > 0 && passed === batch.targetCount && total === batch.targetCount;
  const paused = (await prisma.workflowControl.findUnique({ where: { id: 1 } }))?.paused ?? false;

  const status =
    allPassed && hasBatchFiles
      ? "COMPLETED"
      : paused
        ? "PAUSED"
        : terminal && failed > 0
          ? "NEEDS_ATTENTION"
          : "RUNNING";
  const settled = status === "COMPLETED" || status === "NEEDS_ATTENTION";
  await prisma.batch.update({
    where: { id: batchId },
    data: {
      completedCount: passed,
      passedCount: passed,
      failedCount: failed,
      pipelineStage: allPassed ? "complete" : "autonomous",
      supervisorStatus: allPassed ? "complete" : terminal && failed > 0 ? "needs_attention" : paused ? "paused" : "autonomous",
      status,
      completedAt: settled ? new Date() : null,
    },
  });
}

export async function writeGameConfig(taskId: string, content: string) {
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  const targetDir = task.packagePath || task.workspacePath;
  const target = path.join(targetDir, "game_config.json");
  await writeFile(target, content, "utf8");
  return target;
}
