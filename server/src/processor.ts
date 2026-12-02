import { access, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { executeOfficialPackageAudit } from "./audit-adapter.js";
import {
  formatPlannedAudioSummary,
  generateAudioAssetsForPackage,
  resolvePlannedAudioSpecs,
  type PlannedAudioAsset,
} from "./audio-synth.js";
import { getBridgeStatus } from "./cli-bridge/client.js";
import {
  formatPlanned2dAssetsSummary,
  formatPlanned3dAssetsSummary,
  generateCliAssets,
  normalizeAssetRequests,
  prepare3dAssetsForPackage,
  upsertAssetMapEntries,
  type Planned3dAssets,
} from "./cli-assets.js";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { notifyDashboard } from "./events.js";
import { detectLocalBlender } from "./host-media.js";
import { addLog } from "./logging.js";
import { captureVisualCriticKeyframes, runUnifiedPlaytestAndVisualGate } from "./playtest-harness.js";
import { runLocalProcess as runProcess } from "./process-runner.js";
import { refreshBatchCounts } from "./production.js";
import { resolveStylePreset } from "./prompts/factory-prompts.js";
import { createRuntime, terminateAgentTask, type AgentRuntime, type AgentTask, type AssetProvider } from "./runtime.js";
import {
  finalizeDraftPackageToSlug,
  findExistingPackageDir,
  normalizeGameSlug,
  resolveTaskPackageDir,
  sanitizeDeliverablePackage,
  scaffoldGameWorkspace,
} from "./scaffold.js";

export class TaskCancelledError extends Error {}
export class WorkflowPausedError extends Error {}

const supervisorLeaseMs = 90_000;

type ClaimedTask = { taskId: string; workerNumber: number };

export async function claimTask(taskId: string): Promise<ClaimedTask | undefined> {
  return prisma.$transaction(async (tx) => {
    const task = await tx.gameTask.findUnique({ where: { id: taskId } });
    if (!task || task.status !== "QUEUED" || task.interactiveTurnId) return undefined;
    const worker = await tx.worker.findFirst({ where: { status: "idle", number: { lte: config.maxConcurrency } }, orderBy: { number: "asc" } });
    if (!worker) return undefined;
    const now = new Date();
    const workerResult = await tx.worker.updateMany({
      where: { number: worker.number, status: "idle" },
      data: { status: "running", currentTaskId: taskId, currentStage: "claiming", startedAt: now },
    });
    if (workerResult.count !== 1) return undefined;
    const taskResult = await tx.gameTask.updateMany({
      where: { id: taskId, status: "QUEUED", interactiveTurnId: null },
      data: {
        status: "DEVELOPING",
        stage: "plan",
        workerNumber: worker.number,
        startedAt: task.startedAt ?? now,
        heartbeatAt: now,
        leaseUntil: new Date(now.getTime() + supervisorLeaseMs),
        styleIndex: task.styleIndex ?? now.getSeconds() % 4,
        attempt: { increment: 1 },
      },
    });
    if (taskResult.count !== 1) {
      await tx.worker.update({ where: { number: worker.number }, data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } });
      return undefined;
    }
    return { taskId, workerNumber: worker.number };
  });
}

async function resolveActivePackageTarget(task: {
  id: string;
  gameNumber: number;
  gameSlug: string | null;
  packagePath: string | null;
  workspacePath: string;
}): Promise<{ packageDir: string; gameSlug: string; isIsolated: boolean }> {
  const workspace = path.resolve(task.workspacePath);
  if (task.packagePath && (await fileOrDirExists(task.packagePath))) {
    const slug = task.gameSlug || path.basename(task.packagePath);
    return { packageDir: path.resolve(task.packagePath), gameSlug: slug, isIsolated: true };
  }
  const found = await findExistingPackageDir(workspace, task.gameSlug);
  if (found) {
    return { packageDir: found.dir, gameSlug: found.slug, isIsolated: true };
  }
  if (await fileOrDirExists(path.join(workspace, "index.html"))) {
    return { packageDir: workspace, gameSlug: task.gameSlug || path.basename(workspace), isIsolated: false };
  }
  const fallbackSlug = normalizeGameSlug(task.gameSlug, task.gameNumber);
  return { packageDir: resolveTaskPackageDir(workspace, fallbackSlug), gameSlug: fallbackSlug, isIsolated: true };
}

export async function executeTask(taskId: string, runtime?: AgentRuntime) {
  const claimed = await claimTask(taskId);
  if (!claimed) return;
  const { workerNumber } = claimed;
  let task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId }, include: { batch: true } });
  const workspace = path.resolve(task.workspacePath);
  const logsDir = path.join(workspace, "logs");
  let currentSessionId = task.sessionId ?? undefined;
  let assetProvider: AssetProvider = "codex-imagegen";

  const heartbeat = setInterval(() => {
    void heartbeatGameTask(taskId, workerNumber).catch((error) => console.error("task heartbeat failed", error));
  }, 15_000);
  heartbeat.unref();

  try {
    runtime ??= await createRuntime(task.sessionRuntime);
    assetProvider = await getAssetProvider();
    const blenderAvail = await checkBlenderAvailable();

    await Promise.all([
      mkdir(path.join(workspace, "work"), { recursive: true }),
      mkdir(logsDir, { recursive: true }),
      mkdir(path.join(workspace, "reports", "sessions"), { recursive: true }),
    ]);

    await addLog({
      taskId,
      batchId: task.batchId,
      workerNumber,
      category: "worker",
      stage: "start",
      message: `Worker ${workerNumber} 启动极速双轮净室流水线 ${task.batch.code}/#${String(task.gameNumber).padStart(2, "0")}`,
    });
    await checkControl(taskId);

    const effectiveRerun =
      task.rerunMode === "audit_only" ||
      task.rerunMode === "critic_only" ||
      task.rerunMode === "develop_only" ||
      task.rerunMode === "full"
        ? task.rerunMode
        : task.rebuildRequested
          ? "audit_only"
          : null;

    // Fast Path A: Single-asset regeneration -> post-process -> visual critic -> compliance audit
    if (task.regenerateAssetId) {
      const asset = await prisma.assetGeneration.findUniqueOrThrow({ where: { id: task.regenerateAssetId } });
      if (asset.taskId !== taskId) throw new Error("Asset belongs to another game.");
      const target = await resolveActivePackageTarget(task);
      await stage(taskId, workerNumber, "ASSET_GENERATION", "asset_regeneration", 40);
      const assetTask = attachSessionPersistence(
        buildAgentTask(task, workspace, "assets", {
          gameSlug: target.gameSlug,
          renderMode: (task.renderMode as "auto" | "2d" | "3d") || "2d",
          sessionId: task.sessionRuntime === runtime.id ? task.sessionId ?? undefined : undefined,
          assetProvider,
        }),
        taskId,
        workspace,
        runtime.id,
      );
      const generated = await generateCliAssets(
        runtime,
        assetTask,
        normalizeAssetRequests([{ id: asset.assetId, prompt: asset.prompt }]),
        target.packageDir,
      );
      if (generated.result.sessionId) {
        currentSessionId = generated.result.sessionId;
        await persistSessionId(taskId, workspace, currentSessionId, runtime.id);
      }
      await prisma.gameTask.update({ where: { id: taskId }, data: { regenerateAssetId: null } });
      await checkControl(taskId);
      await buildAndAuditSingleGame(taskId, task.batchId, task.batch.code, workerNumber, workspace, target.packageDir, target.gameSlug, runtime);
      return;
    }

    // Fast Path B: Compliance Audit Only
    if (effectiveRerun === "audit_only") {
      const target = await resolveActivePackageTarget(task);
      if (await fileOrDirExists(path.join(target.packageDir, "index.html"))) {
        await prisma.gameTask.update({ where: { id: taskId }, data: { rerunMode: null, rebuildRequested: false } });
        await buildAndAuditSingleGame(taskId, task.batchId, task.batch.code, workerNumber, workspace, target.packageDir, target.gameSlug, runtime);
        return;
      }
      await prisma.gameTask.update({ where: { id: taskId }, data: { rerunMode: null, rebuildRequested: false } });
    }

    // Fast Path C: 4-Frame Screenshot Visual Critic + Compliance Audit
    if (effectiveRerun === "critic_only") {
      const target = await resolveActivePackageTarget(task);
      if (await fileOrDirExists(path.join(target.packageDir, "index.html"))) {
        await prisma.gameTask.update({ where: { id: taskId }, data: { rerunMode: null, rebuildRequested: false } });
        currentSessionId = await runVisualPlaytestCriticStage({
          task,
          taskId,
          workerNumber,
          workspace,
          packageDir: target.packageDir,
          gameSlug: target.gameSlug,
          runtime,
          sessionId: currentSessionId,
          assetProvider,
        });
        await checkControl(taskId);
        await buildAndAuditSingleGame(taskId, task.batchId, task.batch.code, workerNumber, workspace, target.packageDir, target.gameSlug, runtime);
        return;
      }
      await prisma.gameTask.update({ where: { id: taskId }, data: { rerunMode: null, rebuildRequested: false } });
    }

    let resolvedSlug = task.gameSlug || "";
    let resolvedRenderMode: "2d" | "3d" =
      task.renderMode === "3d"
        ? "3d"
        : task.renderMode === "2d"
          ? "2d"
          : resolveStylePreset(task.styleIndex ?? 0).defaultDimension;
    let packageDir = "";
    let preparedAssetsSummary = "";

    const existingTarget = effectiveRerun === "develop_only" ? await resolveActivePackageTarget(task) : null;
    if (existingTarget && (await fileOrDirExists(existingTarget.packageDir))) {
      resolvedSlug = existingTarget.gameSlug;
      packageDir = existingTarget.packageDir;
      await prisma.gameTask.update({ where: { id: taskId }, data: { rerunMode: null, rebuildRequested: false } });
      await addLog({
        taskId,
        batchId: task.batchId,
        workerNumber,
        category: "stage",
        stage: "develop_rerun",
        message: `保留已生成资产目录 package/${resolvedSlug}/，开启独立净室会话重新研发核心玩法并执行终审。`,
      });

      await checkControl(taskId);
      await stage(taskId, workerNumber, "DEVELOPING", "develop", 58);
      const developTask = attachSessionPersistence(
        buildAgentTask(task, workspace, "develop", {
          gameSlug: resolvedSlug,
          renderMode: resolvedRenderMode,
          preparedAssetsSummary,
          sessionId: undefined,
          assetProvider,
        }),
        taskId,
        workspace,
        runtime.id,
      );
      const devSessionInit = await runtime.createSession(developTask);
      const devResult = await runtime.executeTask(developTask, devSessionInit);
      if (devResult.sessionId) {
        currentSessionId = devResult.sessionId;
        await persistSessionId(taskId, workspace, currentSessionId, runtime.id);
      }
      await logAgent(task.id, task.batchId, workerNumber, "develop", devResult);
      if (devResult.exitCode !== 0) throw new Error(`Core gameplay development failed (${devResult.exitCode}): ${tail(devResult.output)}`);
      await sanitizeDeliverablePackage(packageDir, resolvedSlug);
    } else {
      // =========================================================
      // STAGE 1 (Turn 1 · xhigh deep creativity): Master Design & Asset Blueprint
      // =========================================================
      await stage(taskId, workerNumber, "DEVELOPING", "plan", 15);
      const planTask = attachSessionPersistence(
        buildAgentTask(task, workspace, "plan", {
          gameSlug: task.gameSlug || `Draft-${String(task.gameNumber).padStart(3, "0")}`,
          renderMode: (task.renderMode as "auto" | "2d" | "3d") || "auto",
          blenderAvailable: blenderAvail,
          sessionId: undefined, // Fresh clean-room xhigh planning session
          assetProvider,
        }),
        taskId,
        workspace,
        runtime.id,
      );
      const planSessionId = await runtime.createSession(planTask);
      await prisma.gameTask.update({ where: { id: taskId }, data: { runtimeMode: runtime.id, rerunMode: null, rebuildRequested: false } });
      const planRes = await runtime.executeTask(planTask, planSessionId);
      currentSessionId = planRes.sessionId;
      if (!runtime.simulation && !currentSessionId) throw new Error("SDK did not emit a verified session ID");
      await logAgent(task.id, task.batchId, workerNumber, "plan", planRes);
      if (planRes.exitCode !== 0) throw new Error(`Planning stage failed (${planRes.exitCode}): ${tail(planRes.output)}`);

      const plan = await readAgentPlan(workspace);
      if (runtime.simulation) {
        await markAttention(taskId, workspace, "模拟模式仅记录规划，不生成真实游戏与审核通过证据。");
        return;
      }

      resolvedSlug = await allocateUniqueSlugInBatch(task.batchId, taskId, normalizeGameSlug(plan.gameSlug, task.gameNumber));
      if (task.renderMode === "2d" || task.renderMode === "3d") {
        resolvedRenderMode = task.renderMode;
      } else if (plan.renderMode === "3d" || plan.renderMode === "2d") {
        resolvedRenderMode = plan.renderMode;
      }

      const rawRequests = plan.imageAssets ?? plan.assetRequests ?? plan.assets ?? [];
      if (!Array.isArray(rawRequests) || rawRequests.length === 0) {
        throw new Error("Planning stage must produce at least one bitmap request in imageAssets.");
      }
      const normalizedReqs = normalizeAssetRequests(rawRequests);
      const plannedAudioSpecs = resolvePlannedAudioSpecs(plan.audioAssets);

      const draftSlug = `Draft-${String(task.gameNumber).padStart(3, "0")}`;
      await scaffoldGameWorkspace({
        workspacePath: workspace,
        gameSlug: resolvedSlug,
        renderMode: resolvedRenderMode,
        category: plan.category,
        shortDescription: plan.shortDescription,
        styleIndex: task.styleIndex ?? 0,
      });
      packageDir = await finalizeDraftPackageToSlug({
        workspacePath: workspace,
        draftSlug,
        finalSlug: resolvedSlug,
        renderMode: resolvedRenderMode,
        category: plan.category,
        shortDescription: plan.shortDescription,
      });
      await prisma.gameTask.update({
        where: { id: taskId },
        data: { gameSlug: resolvedSlug, renderMode: resolvedRenderMode, packagePath: packageDir },
      });
      task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId }, include: { batch: true } });

      // Pre-compute deterministic asset IDs & paths from `plan` so `develop` starts immediately at t=0!
      preparedAssetsSummary = [
        ...formatPlanned2dAssetsSummary(normalizedReqs),
        ...(resolvedRenderMode === "3d" ? formatPlanned3dAssetsSummary(plan) : []),
        ...formatPlannedAudioSummary(plannedAudioSpecs),
      ].join("\n");

      // =========================================================
      // STAGE 2 (4-Way Concurrent Execution):
      // [2D Art] + [3D Models] + [WAV SFX & BGM] || [Gameplay Coding (develop)]
      // =========================================================
      await checkControl(taskId);
      await stage(taskId, workerNumber, "DEVELOPING", "parallel_production", 45);
      await addLog({
        taskId,
        batchId: task.batchId,
        workerNumber,
        category: "stage",
        stage: "parallel_production",
        message: `策划蓝图就绪（${resolvedSlug}）：同时并发启动「核心玩法编写」+「2D美术生成」+「${resolvedRenderMode === "3d" ? "3D模型构建 + " : ""}WAV音效与BGM合成」！`,
      });

      const assetTask = buildAgentTask(task, workspace, "assets", {
        gameSlug: resolvedSlug,
        renderMode: resolvedRenderMode,
        sessionId: undefined,
        assetProvider,
      });
      const settingsRow = resolvedRenderMode === "3d" ? await prisma.setting.findUnique({ where: { key: "blenderPath" } }) : null;

      const developTask = attachSessionPersistence(
        buildAgentTask(task, workspace, "develop", {
          gameSlug: resolvedSlug,
          renderMode: resolvedRenderMode,
          preparedAssetsSummary,
          sessionId: undefined, // Clean-room gameplay coding session
          assetProvider,
        }),
        taskId,
        workspace,
        runtime.id,
      );
      const devSessionInit = await runtime.createSession(developTask);

      const [generated2d, prepared3d, generatedAudio, devResult] = await Promise.all([
        generateCliAssets(runtime, assetTask, normalizedReqs, packageDir, { deferManifestWrite: true }),
        resolvedRenderMode === "3d"
          ? prepare3dAssetsForPackage({
              taskId,
              workspace,
              packageDir,
              gameSlug: resolvedSlug,
              plan,
              blenderPath: typeof settingsRow?.value === "string" ? settingsRow.value : config.blenderPath,
              deferManifestWrite: true,
            })
          : Promise.resolve({ summaryLines: [] as string[], mapEntries: [], count: 0 }),
        generateAudioAssetsForPackage({
          packageDir,
          styleIndex: task.styleIndex ?? 0,
          bgmBpm: plan.bgmBpm,
          audioAssets: plan.audioAssets,
        }),
        runtime.executeTask(developTask, devSessionInit),
      ]);

      if (devResult.sessionId) {
        currentSessionId = devResult.sessionId;
        await persistSessionId(taskId, workspace, currentSessionId, runtime.id);
      }
      await Promise.all([
        logAgent(task.id, task.batchId, workerNumber, "asset_generation", generated2d.result),
        logAgent(task.id, task.batchId, workerNumber, "develop", devResult),
      ]);
      if (devResult.exitCode !== 0) {
        throw new Error(`Core gameplay development failed (${devResult.exitCode}): ${tail(devResult.output)}`);
      }

      // Atomic Join: Merge 2D + 3D + Audio manifests and sync js/platform-data.js with Agent's game_config.json!
      await upsertAssetMapEntries(packageDir, [
        ...generated2d.assetMapAdditions,
        ...prepared3d.mapEntries,
        ...generatedAudio.mapEntries,
      ]);
      await sanitizeDeliverablePackage(packageDir, resolvedSlug);

      await addLog({
        taskId,
        batchId: task.batchId,
        workerNumber,
        category: "imagegen",
        stage: "parallel_production",
        message: `并发管线汇合完成（package/${resolvedSlug}/）：代码 + 2D图片 ${generated2d.assets.length} 张 + 音频 ${generatedAudio.count} 轨${resolvedRenderMode === "3d" ? ` + 3D模型 ${prepared3d.count} 个` : ""} 已原子合并同步！`,
      });
    }

    // =========================================================
    // STAGE 3 (0 LLM turns when passing!): Unified Playtest + 4-Frame Telemetry + Official Audit
    // =========================================================
    await checkControl(taskId);
    await buildAndAuditSingleGame(taskId, task.batchId, task.batch.code, workerNumber, workspace, packageDir, resolvedSlug, runtime);
  } catch (error) {
    terminateAgentTask(taskId);
    terminateAgentTask(`${taskId}-imagegen`);
    const taskNow = await prisma.gameTask.findUnique({ where: { id: taskId } });
    if (error instanceof WorkflowPausedError || taskNow?.status === "CANCELLED" || taskNow?.status === "PASSED") return;
    const message = error instanceof Error ? error.message : String(error);
    const attemptsRemain = (taskNow?.attempt ?? 0) < 3;
    const nonRetriable =
      message.includes("HTTP 403") ||
      message.includes("缺少 API Key") ||
      message.includes("Image generation is not enabled") ||
      (taskNow?.repairAttempts ?? 0) >= config.maxRepairs ||
      !attemptsRemain;
    await prisma.gameTask.updateMany({
      where: { id: taskId, status: { notIn: ["CANCELLED", "PASSED"] } },
      data: {
        status: nonRetriable ? "NEEDS_ATTENTION" : "QUEUED",
        stage: nonRetriable ? "failed" : "retry_wait",
        lastError: message,
        finishedAt: nonRetriable ? new Date() : null,
        workerNumber: null,
      },
    });
    await addLog({ taskId, batchId: task.batchId, workerNumber, category: "error", stage: "failed", level: "error", message, details: { sessionId: currentSessionId } });
    if (!nonRetriable) throw error;
  } finally {
    clearInterval(heartbeat);
    await prisma.worker.update({ where: { number: workerNumber }, data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } }).catch(() => undefined);
    await finalizeBatchIfAllPassed(task.batchId).catch((err) => console.error("batch finalize check failed", err));
    await refreshBatchCounts(task.batchId).catch(() => undefined);
    notifyDashboard();
  }
}

async function runVisualPlaytestCriticStage(opts: {
  task: { id: string; batchId: string; ideaId: string; ideaDescription: string; styleIndex: number | null; gameSlug?: string | null; renderMode?: string };
  taskId: string;
  workerNumber: number;
  workspace: string;
  packageDir: string;
  gameSlug: string;
  runtime: AgentRuntime;
  sessionId?: string;
  assetProvider: AssetProvider;
}): Promise<string | undefined> {
  await stage(opts.taskId, opts.workerNumber, "AUDITING", "visual_critic", 76);
  const capture = await captureVisualCriticKeyframes(opts.packageDir, opts.workspace);

  await addLog({
    taskId: opts.taskId,
    batchId: opts.task.batchId,
    workerNumber: opts.workerNumber,
    category: "critic",
    stage: "visual_critic",
    level: capture.hardVisualFailures.length ? "warn" : "info",
    message: capture.available
      ? `已自动抓拍 ${capture.frames.length} 张 390×844 实机试玩关键帧，正在执行制作人/主美多模态体验评审与精修。`
      : "无头浏览器暂不可用，跳过截图抓拍并继续代码评审。",
  });
  notifyDashboard();

  const criticTask = attachSessionPersistence(
    buildAgentTask(opts.task, opts.workspace, "critic", {
      gameSlug: opts.gameSlug,
      renderMode: opts.task.renderMode === "3d" ? "3d" : "2d",
      criticTelemetry: capture.telemetrySummary,
      imagePaths: capture.frames.map((f) => f.absPath),
      sessionId: undefined, // Clean multimodal critic turn without 10M token history
      assetProvider: opts.assetProvider,
    }),
    opts.taskId,
    opts.workspace,
    opts.runtime.id,
  );
  const nextSession = await opts.runtime.createSession(criticTask);
  const criticRes = await opts.runtime.executeTask(criticTask, nextSession);
  const resolvedSession = criticRes.sessionId || opts.sessionId;
  if (resolvedSession) {
    await persistSessionId(opts.taskId, opts.workspace, resolvedSession, opts.runtime.id);
  }
  await logAgent(opts.taskId, opts.task.batchId, opts.workerNumber, "visual_critic", criticRes);
  await sanitizeDeliverablePackage(opts.packageDir, opts.gameSlug);
  return resolvedSession;
}

async function buildAndAuditSingleGame(
  taskId: string,
  batchId: string,
  batchCode: string,
  workerNumber: number,
  workspaceRoot: string,
  packageDir: string,
  gameSlug: string,
  runtime: AgentRuntime,
) {
  await stage(taskId, workerNumber, "BUILDING", "build", 82);
  const build = await runBuild(workspaceRoot, packageDir);
  await mkdir(path.join(workspaceRoot, "logs"), { recursive: true });
  await writeFile(path.join(workspaceRoot, "logs", "build-report.md"), build.report, "utf8");
  if (!build.passed) throw new Error(`Game build failed: ${build.report.slice(-2000)}`);

  await sanitizeDeliverablePackage(packageDir, gameSlug);
  await validateDeliverableRoot(packageDir);

  await prisma.gameTask.update({
    where: { id: taskId },
    data: { developedAt: new Date(), packagePath: packageDir, gameSlug, progress: 86 },
  });

  await checkControl(taskId);
  let current = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  let [playtest, audit] = await Promise.all([
    runUnifiedPlaytestAndVisualGate(packageDir, workspaceRoot),
    runAudit(workspaceRoot, packageDir, taskId, 0),
  ]);

  const configuredRepairLimit = Number((await prisma.setting.findUnique({ where: { key: "maxRepairAttempts" } }))?.value ?? config.maxRepairs);
  const repairLimit = Math.max(0, Math.min(configuredRepairLimit, 2));

  while ((audit.status === "FAIL" || (!playtest.passed && playtest.available)) && current.repairAttempts < repairLimit) {
    await checkControl(taskId);
    const nextRepair = current.repairAttempts + 1;
    await stage(taskId, workerNumber, "REPAIRING", "repair", Math.min(97, 90 + nextRepair * 3), { repairAttempts: nextRepair });

    const combinedFailureContext = [
      !playtest.passed && playtest.available ? playtest.reportMarkdown : "",
      audit.status === "FAIL" ? audit.report : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const repairTask = attachSessionPersistence(
      buildAgentTask(current, workspaceRoot, "repair", {
        gameSlug,
        renderMode: current.renderMode === "3d" ? "3d" : "2d",
        failureContext: combinedFailureContext,
        imagePaths: !playtest.passed && playtest.frames.length > 0 ? playtest.frames.map((f) => f.absPath) : undefined,
        sessionId: undefined, // Fresh surgical repair session with zero stale history bloat
        assetProvider: await getAssetProvider(),
      }),
      current.id,
      workspaceRoot,
      runtime.id,
    );
    const sessionId = await runtime.createSession(repairTask);
    const repairRes = await runtime.executeTask(repairTask, sessionId);
    if (repairRes.sessionId) await persistSessionId(current.id, workspaceRoot, repairRes.sessionId, runtime.id);
    await logAgent(current.id, batchId, workerNumber, "repair", repairRes);
    if (repairRes.exitCode !== 0) throw new Error(`Agent repair failed: ${tail(repairRes.output)}`);

    const rebuild = await runBuild(workspaceRoot, packageDir);
    await writeFile(path.join(workspaceRoot, "logs", `repair-build-${nextRepair}.md`), rebuild.report, "utf8");
    if (!rebuild.passed) throw new Error(`Repair build failed: ${rebuild.report.slice(-2000)}`);

    await sanitizeDeliverablePackage(packageDir, gameSlug);
    await validateDeliverableRoot(packageDir);
    await checkControl(taskId);
    current = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
    [playtest, audit] = await Promise.all([
      runUnifiedPlaytestAndVisualGate(packageDir, workspaceRoot),
      runAudit(workspaceRoot, packageDir, taskId, nextRepair),
    ]);
  }

  if (audit.status !== "PASS" || (!playtest.passed && playtest.available)) {
    const combinedReport = [!playtest.passed ? playtest.reportMarkdown : "", audit.report].filter(Boolean).join("\n\n");
    const reason =
      audit.status === "UNVERIFIED"
        ? "审核运行证据不完整（UNVERIFIED），需检查运行环境后复审。"
        : `自动修复已达上限（${repairLimit} 次），仍有质检/终审项未通过；可在 Studio 查看报告微调或重跑。`;
    await markReviewAttention(taskId, workspaceRoot, reason, audit.status === "UNVERIFIED" ? "UNVERIFIED" : "FAIL", combinedReport);
    await addLog({ taskId, batchId, workerNumber, category: "review", stage: "needs_attention", level: "warn", message: reason });
    return;
  }

  await checkControl(taskId);

  const passedUpdate = await prisma.gameTask.updateMany({
    where: { id: taskId, status: { not: "CANCELLED" } },
    data: {
      status: "PASSED",
      stage: "passed",
      progress: 100,
      reviewStatus: "PASS",
      packagePath: packageDir,
      gameSlug,
      lastError: null,
      finishedAt: new Date(),
      workerNumber: null,
      heartbeatAt: null,
      leaseUntil: null,
    },
  });
  if (passedUpdate.count !== 1) throw new TaskCancelledError();
  await addLog({
    taskId,
    batchId,
    workerNumber,
    category: "review",
    stage: "passed",
    message: `${batchCode}/${gameSlug} 极速双轮研发、4 帧实机试玩遥测与全套合规终审一次通过，即刻可玩可导出！`,
  });
}

export async function executeBatchReview(batchId: string) {
  await finalizeBatchIfAllPassed(batchId);
}

async function finalizeBatchIfAllPassed(batchId: string) {
  const batch = await prisma.batch.findUnique({ where: { id: batchId }, include: { tasks: { orderBy: { gameNumber: "asc" } } } });
  if (!batch || batch.tasks.length < batch.targetCount) return;
  if (batch.tasks.some((t) => t.status !== "PASSED")) return;

  const batchOutDir = path.join(config.productionRoot, batch.code);
  await mkdir(batchOutDir, { recursive: true });

  for (const task of batch.tasks) {
    const target = await resolveActivePackageTarget(task);
    const destDir = path.join(batchOutDir, target.gameSlug);
    if (path.resolve(target.packageDir) !== path.resolve(destDir)) {
      const destExists = await fileOrDirExists(destDir);
      if (!destExists && (await fileOrDirExists(target.packageDir))) {
        await cp(target.packageDir, destDir, { recursive: true });
      }
    }
    if (await fileOrDirExists(destDir)) {
      await prisma.gameTask.update({
        where: { id: task.id },
        data: { artifactPath: destDir },
      });
    }
  }

  await writeBatchSummaryFiles(batch.code, batch.id, batch.tasks);
}

async function writeBatchSummaryFiles(
  batchCode: string,
  batchId: string,
  tasks: Array<{ id: string; gameNumber: number; gameSlug: string | null; ideaId: string; ideaDescription: string; reviewStatus: string | null; runtimeMode: string | null; repairAttempts: number }>,
) {
  const batchDir = path.join(config.productionRoot, batchCode);
  const rows = [["game_number", "game_slug", "idea_id", "idea_description", "review_status"]];
  for (const task of tasks) {
    const slug = task.gameSlug || `Game-${String(task.gameNumber).padStart(3, "0")}`;
    rows.push([String(task.gameNumber), slug, task.ideaId, task.ideaDescription, task.reviewStatus ?? "PASS"]);
  }
  const csv = rows.map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(",")).join("\r\n") + "\r\n";
  const generatedAssets = await prisma.assetGeneration.count({
    where: { taskId: { in: tasks.map((task) => task.id) }, status: "generated" },
  });
  const runtimeModes = [...new Set(tasks.map((task) => task.runtimeMode || "unknown"))].join(", ");
  const repairs = tasks.reduce((total, task) => total + task.repairAttempts, 0);
  const summary = [
    `# ${batchCode} Production Summary`,
    "",
    `- Total games: ${tasks.length}`,
    `- Review-approved: ${tasks.filter((t) => t.reviewStatus === "PASS").length}`,
    `- Agent runtime(s): ${runtimeModes}`,
    `- Validated generated image assets: ${generatedAssets}`,
    `- Automatic repair attempts: ${repairs}`,
    `- Completed at: ${new Date().toISOString()}`,
    "",
  ].join("\n");
  await writeFile(path.join(batchDir, "games-index.csv"), csv, "utf8");
  await writeFile(path.join(batchDir, "batch-summary.md"), summary, "utf8");
  await addLog({ batchId, category: "archive", stage: "complete", message: `${batchCode} 全部游戏已归档至 batches/${batchCode}/。` });
}

async function allocateUniqueSlugInBatch(batchId: string, taskId: string, candidateSlug: string): Promise<string> {
  const siblings = await prisma.gameTask.findMany({
    where: { batchId, id: { not: taskId } },
    select: { gameSlug: true },
  });
  const used = new Set(siblings.map((s) => (s.gameSlug || "").toLowerCase()).filter(Boolean));
  if (!used.has(candidateSlug.toLowerCase())) return candidateSlug;
  let suffix = 2;
  while (used.has(`${candidateSlug}-${suffix}`.toLowerCase())) suffix += 1;
  return `${candidateSlug}-${suffix}`;
}

async function checkBlenderAvailable(): Promise<boolean> {
  if (config.agentExecutionMode === "host-bridge") {
    const status = await getBridgeStatus();
    if (status.host?.blender?.available) return true;
    return Boolean(config.blenderPath);
  }
  const local = await detectLocalBlender(config.blenderPath);
  return local.available;
}

async function validateDeliverableRoot(packageDir: string) {
  const required = ["index.html", "manifest.json", "icon.png", "asset_map.json", "game_config.json", "cover/poster.jpg"];
  for (const relative of required) {
    await access(path.join(packageDir, relative)).catch(() => {
      throw new Error(`Missing required deliverable game file in ${path.basename(packageDir)}/: ${relative}`);
    });
  }
}

async function runBuild(workspaceRoot: string, packageDir: string) {
  const workBuildPkg = path.join(workspaceRoot, "work", "build-src", "package.json");
  const inPkgJson = path.join(packageDir, "package.json");

  if (await fileOrDirExists(workBuildPkg)) {
    const buildSrc = path.dirname(workBuildPkg);
    const install = await runProcess("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], buildSrc, 5 * 60_000);
    if (install.code !== 0) return { passed: false, report: `npm ci failed in work/build-src\n${install.output}` };
    const build = await runProcess("npm", ["run", "build", "--if-present"], buildSrc, 5 * 60_000);
    return { passed: build.code === 0, report: `npm run build (work/build-src) exit=${build.code}\n${build.output}` };
  }

  if (await fileOrDirExists(inPkgJson)) {
    const install = await runProcess("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], packageDir, 5 * 60_000);
    if (install.code !== 0) {
      await rm(path.join(packageDir, "node_modules"), { recursive: true, force: true }).catch(() => undefined);
      return { passed: false, report: `npm ci failed\n${install.output}` };
    }
    const build = await runProcess("npm", ["run", "build", "--if-present"], packageDir, 5 * 60_000);
    await rm(path.join(packageDir, "node_modules"), { recursive: true, force: true }).catch(() => undefined);
    return { passed: build.code === 0, report: `npm run build exit=${build.code}\n${build.output}` };
  }

  return { passed: true, report: "Clean static HTML5/Canvas/Three.js package: no npm build compilation required.\n" };
}

async function runAudit(
  workspaceRoot: string,
  packageDir: string,
  taskId: string,
  attempt = 0,
): Promise<{ status: "PASS" | "FAIL" | "UNVERIFIED"; passed: boolean; evidenceComplete: boolean; report: string }> {
  const taskRow = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  if (taskRow.workerNumber) {
    await stage(taskId, taskRow.workerNumber, "AUDITING", "audit", Math.min(96, 88 + attempt * 3));
  }
  const updatedSeq = await prisma.gameTask.update({
    where: { id: taskId },
    data: { auditAttempts: { increment: 1 } },
    select: { auditAttempts: true },
  });
  const auditSequence = updatedSeq.auditAttempts;

  const logsDir = path.join(workspaceRoot, "logs");
  await mkdir(logsDir, { recursive: true });
  const attemptReportPath = path.join(logsDir, `audit-attempt-${auditSequence}.md`);
  const latestReportPath = path.join(logsDir, "review-report.md");

  const skillRoot = path.join(config.skillsRoot, "h5-mobile-game-production");
  const auditRoot = path.join(config.logRoot, "evidence", taskId, `attempt-${auditSequence}`);
  await mkdir(auditRoot, { recursive: true });

  const python = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");
  const packageScript = path.join(skillRoot, "scripts", "audit_h5_package.py");
  const syntaxScript = path.join(skillRoot, "scripts", "js_syntax_check.py");
  const auditWorkflow = path.join(config.skillsRoot, "h5-package-audit-workflow");

  const [staticScan, syntax, officialAudit] = await Promise.all([
    runProcess(python, [packageScript, packageDir, "--report", path.join(auditRoot, "package-audit.md")], skillRoot, 120_000),
    runProcess(python, [syntaxScript, packageDir], skillRoot, 120_000),
    runOfficialPackageAudit(packageDir, auditWorkflow, auditRoot),
  ]);

  const hardFailure = staticScan.code === 1 || syntax.code === 1 || officialAudit.status === "FAIL";
  const evidenceComplete = staticScan.code === 0 && syntax.code === 0 && officialAudit.status === "PASS";
  const status = hardFailure ? "FAIL" : evidenceComplete ? "PASS" : "UNVERIFIED";

  const report = [
    `# Package Audit Attempt #${auditSequence} — ${path.basename(packageDir)}`,
    "",
    `**Result: ${status}**`,
    "",
    `- Static structure & API compliance (\`audit_h5_package.py\`): **${label(staticScan.code)}**`,
    `- JavaScript syntax check (\`js_syntax_check.py\`): **${label(syntax.code)}**`,
    `- Official PS1 package + UTF-8 + Playwright \`file://\` browser runtime: **${officialAudit.status}**`,
    "",
    "## Detailed Diagnostic Output",
    "",
    "```text",
    `[STATIC PACKAGE SCAN]\n${staticScan.output.slice(-3500)}\n\n[JS SYNTAX]\n${syntax.output.slice(-1500)}\n\n[OFFICIAL PS1 + FILE:// RUNTIME AUDIT]\n${
      officialAudit.summary ? JSON.stringify(officialAudit.summary, null, 2).slice(-6000) : officialAudit.error
    }`,
    "```",
  ].join("\n");

  await writeFile(attemptReportPath, report, "utf8");
  await writeFile(latestReportPath, report, "utf8");
  await prisma.gameTask.update({ where: { id: taskId }, data: { reviewStatus: status } });
  await addLog({
    taskId,
    batchId: taskRow.batchId,
    workerNumber: taskRow.workerNumber,
    category: "audit",
    stage: "audit",
    level: status === "PASS" ? "info" : status === "UNVERIFIED" ? "warn" : "error",
    message: `合规终审第 ${auditSequence} 轮结果：${status}（目标包：${path.basename(packageDir)}/）`,
  });
  return { status, passed: status === "PASS", evidenceComplete, report };
}

async function runOfficialPackageAudit(
  packageDir: string,
  auditWorkflow: string,
  auditRoot: string,
): Promise<{ status: "PASS" | "FAIL" | "UNVERIFIED"; summary?: Record<string, unknown>; error?: string }> {
  return executeOfficialPackageAudit({
    packageDir,
    auditWorkflow,
    auditRoot,
    projectRoot: config.projectRoot,
  });
}

function label(code: number) {
  return code === 0 ? "PASS" : code === 2 || code === 127 ? "UNAVAILABLE" : "FAIL";
}

async function heartbeatGameTask(taskId: string, workerNumber: number) {
  const now = new Date();
  await Promise.all([
    prisma.gameTask.updateMany({
      where: { id: taskId, workerNumber, status: { in: ["DEVELOPING", "ASSET_GENERATION", "BUILDING", "AUDITING", "REPAIRING"] } },
      data: { heartbeatAt: now, leaseUntil: new Date(now.getTime() + supervisorLeaseMs) },
    }),
    prisma.worker.updateMany({ where: { number: workerNumber, status: "running" }, data: { updatedAt: now } }),
  ]);
}

async function checkControl(taskId: string) {
  while (true) {
    const [control, task] = await Promise.all([
      prisma.workflowControl.findUnique({ where: { id: 1 } }),
      prisma.gameTask.findUnique({ where: { id: taskId }, select: { status: true, stage: true } }),
    ]);
    if (task?.status === "CANCELLED") throw new TaskCancelledError();
    if (!control?.paused) {
      if (task?.status === "PAUSED") {
        const statuses: Record<string, string> = {
          greybox: "DEVELOPING",
          playability_gate: "DEVELOPING",
          greybox_fix: "DEVELOPING",
          planning: "DEVELOPING",
          plan: "DEVELOPING",
          parallel_production: "DEVELOPING",
          development: "DEVELOPING",
          develop: "DEVELOPING",
          visual_polish: "DEVELOPING",
          asset_generation: "ASSET_GENERATION",
          build: "BUILDING",
          visual_critic: "AUDITING",
          audit: "AUDITING",
          repair: "REPAIRING",
        };
        const status = statuses[task.stage ?? ""] ?? "DEVELOPING";
        await prisma.gameTask.updateMany({ where: { id: taskId, status: "PAUSED" }, data: { status: status as never } });
        await prisma.worker.updateMany({ where: { currentTaskId: taskId }, data: { status: "running" } });
      }
      return;
    }
    await prisma.gameTask.updateMany({ where: { id: taskId, status: { not: "CANCELLED" } }, data: { status: "PAUSED" } });
    await prisma.worker.updateMany({ where: { currentTaskId: taskId }, data: { status: "paused" } });
    await notifyStage(taskId, "paused", "任务已完成当前安全步骤，等待工作流恢复。", "warn");
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

async function stage(
  taskId: string,
  workerNumber: number,
  status: "DEVELOPING" | "ASSET_GENERATION" | "BUILDING" | "AUDITING" | "REPAIRING",
  stageName: string,
  progress: number,
  extra: Record<string, unknown> = {},
) {
  const updated = await prisma.gameTask.updateMany({
    where: { id: taskId, status: { not: "CANCELLED" } },
    data: { status, stage: stageName, progress, ...extra },
  });
  if (updated.count !== 1) throw new TaskCancelledError();
  await prisma.worker.update({ where: { number: workerNumber }, data: { currentStage: stageName, status: "running" } });
  const task = await prisma.gameTask.findUnique({ where: { id: taskId }, select: { batchId: true } });
  await addLog({ taskId, batchId: task?.batchId, workerNumber, category: "stage", stage: stageName, message: `进入阶段 ${stageName}（${progress}%）。` });
  notifyDashboard();
}

function buildAgentTask(
  task: { id: string; ideaId: string; ideaDescription: string; styleIndex: number | null; gameSlug?: string | null; renderMode?: string },
  workspace: string,
  stageName: AgentTask["stage"],
  opts: {
    gameSlug?: string;
    renderMode?: "auto" | "2d" | "3d";
    blenderAvailable?: boolean;
    preparedAssetsSummary?: string;
    criticTelemetry?: string;
    failureContext?: string;
    imagePaths?: string[];
    sessionId?: string;
    assetProvider?: AssetProvider;
  } = {},
): AgentTask {
  return {
    taskId: task.id,
    ideaId: task.ideaId,
    idea: task.ideaDescription,
    styleIndex: task.styleIndex ?? 0,
    workspace,
    gameSlug: opts.gameSlug ?? task.gameSlug ?? undefined,
    renderMode: opts.renderMode ?? (task.renderMode === "3d" || task.renderMode === "2d" ? task.renderMode : "auto"),
    blenderAvailable: opts.blenderAvailable,
    preparedAssetsSummary: opts.preparedAssetsSummary,
    criticTelemetry: opts.criticTelemetry,
    stage: stageName,
    assetProvider: opts.assetProvider,
    imagePaths: opts.imagePaths,
    failureContext: opts.failureContext,
    sessionId: opts.sessionId,
  };
}

async function getAssetProvider(): Promise<AssetProvider> {
  const row = await prisma.setting.findUnique({ where: { key: "assetProvider" }, select: { value: true } });
  const provider = String(row?.value ?? "codex-imagegen");
  if (provider !== "codex-imagegen" && provider !== "skills-image2") throw new Error(`Unsupported image provider: ${provider}`);
  return provider;
}

function attachSessionPersistence(agentTask: AgentTask, taskId: string, workspace: string, runtimeId: string): AgentTask {
  agentTask.onSessionId = (sessionId) => persistSessionId(taskId, workspace, sessionId, runtimeId);
  let lastLogAt = 0;
  agentTask.onEvent = async (event) => {
    if (Date.now() - lastLogAt < 1000 && event.type !== "session" && event.type !== "status") return;
    lastLogAt = Date.now();
    const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId }, select: { batchId: true, workerNumber: true } });
    await addLog({
      taskId,
      batchId: task.batchId,
      workerNumber: task.workerNumber,
      category: "agent",
      stage: agentTask.stage,
      message: event.text.slice(-4000),
      level: event.type === "stderr" ? "warn" : "info",
      details: { runtime: runtimeId, eventType: event.type },
    });
  };
  return agentTask;
}

async function persistSessionId(taskId: string, workspace: string, sessionId: string, runtime: string) {
  await prisma.gameTask.update({ where: { id: taskId }, data: { sessionId, sessionRuntime: runtime, runtimeMode: runtime } });
  await mkdir(path.join(workspace, "work"), { recursive: true });
  await writeFile(
    path.join(workspace, "work", "agent-session.json"),
    JSON.stringify({ sessionId, persistedAt: new Date().toISOString(), runtime, workspace }, null, 2),
    "utf8",
  );
}

type ParsedAgentPlan = Planned3dAssets & {
  gameSlug?: string;
  shortDescription?: string;
  category?: string;
  renderMode?: "2d" | "3d";
  bgmBpm?: number;
  hookSummary?: string;
  twistMechanic?: string;
  imageAssets?: Array<{ id?: string; role?: string; prompt?: string }>;
  audioAssets?: PlannedAudioAsset[];
  assetRequests?: Array<{ id?: string; role?: string; prompt?: string }>;
  assets?: Array<{ id?: string; role?: string; prompt?: string }>;
};

async function readAgentPlan(workspace: string): Promise<ParsedAgentPlan> {
  const candidates = ["work/agent-plan.json", "reports/agent-plan.json", "asset-request.json", "reports/asset-request.json"];
  for (const rel of candidates) {
    try {
      const value = JSON.parse(await readFile(path.join(workspace, rel), "utf8"));
      return Array.isArray(value) ? { assetRequests: value } : (value as ParsedAgentPlan);
    } catch {
      /* Try next candidate */
    }
  }
  throw new Error("Greybox/Planning stage did not produce valid work/agent-plan.json");
}

async function markReviewAttention(taskId: string, workspaceRoot: string, message: string, status: "FAIL" | "UNVERIFIED", details: string) {
  const report = ["# Manual Attention Required", "", message, "", details].join("\n");
  const logsDir = path.join(workspaceRoot, "logs");
  await mkdir(logsDir, { recursive: true });
  await writeFile(path.join(logsDir, "review-report.md"), report, "utf8");
  await prisma.gameTask.update({
    where: { id: taskId },
    data: { status: "NEEDS_ATTENTION", stage: "review_needs_attention", progress: 100, reviewStatus: status, lastError: message, finishedAt: new Date(), workerNumber: null },
  });
}

async function markAttention(taskId: string, workspaceRoot: string, message: string, details?: string) {
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  const report = ["# Manual Attention Required", "", message, "", details ?? ""].join("\n");
  const logsDir = path.join(workspaceRoot, "logs");
  await mkdir(logsDir, { recursive: true });
  await writeFile(path.join(logsDir, "review-report.md"), report, "utf8");
  await prisma.gameTask.update({
    where: { id: taskId },
    data: { status: "NEEDS_ATTENTION", stage: "needs_attention", progress: 100, reviewStatus: "UNVERIFIED", lastError: message, finishedAt: new Date(), workerNumber: null },
  });
  await addLog({ taskId, batchId: task.batchId, category: "review", stage: "needs_attention", level: "warn", message });
}

async function notifyStage(taskId: string, stageName: string, message: string, level: string) {
  const task = await prisma.gameTask.findUnique({ where: { id: taskId }, select: { batchId: true } });
  await addLog({ taskId, batchId: task?.batchId, category: "stage", stage: stageName, level, message });
}

async function logAgent(
  taskId: string,
  batchId: string,
  workerNumber: number,
  stageName: string,
  result: { mode: string; sessionId: string; exitCode: number; output: string; events: unknown[]; usage?: unknown },
) {
  await addLog({
    taskId,
    batchId,
    workerNumber,
    category: "agent",
    stage: stageName,
    level: result.exitCode === 0 ? "info" : "error",
    message: result.output.slice(-12000),
    details: { mode: result.mode, sessionId: result.sessionId, exitCode: result.exitCode, usage: result.usage, events: result.events.slice(-50) },
  });
}

function tail(value: string) {
  return value.slice(-3000);
}

async function fileOrDirExists(target: string) {
  return access(target).then(() => true, () => false);
}
