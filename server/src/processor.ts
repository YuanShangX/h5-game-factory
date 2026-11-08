import { runLocalProcess as runProcess } from "./process-runner.js";
import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db.js";
import { config } from "./config.js";
import { createRuntime, type AgentRuntime, type AgentTask, type AssetProvider } from "./runtime.js";
import { addLog } from "./logging.js";
import { generateCliAssets, normalizeAssetRequests } from "./cli-assets.js";
import { notifyDashboard } from "./events.js";
import { enqueueBatchReviewIfReady, refreshBatchCounts } from "./production.js";
import { canArchiveBatch, isDevelopmentComplete, nextReviewTask } from "./batch-supervisor-state.js";

export class TaskCancelledError extends Error {}
export class WorkflowPausedError extends Error {}

type ClaimedTask = { taskId: string; workerNumber: number };

export async function claimTask(taskId: string): Promise<ClaimedTask | undefined> {
  return prisma.$transaction(async (tx) => {
    const task = await tx.gameTask.findUnique({ where: { id: taskId } });
    if (!task || task.status !== "QUEUED" || task.interactiveTurnId) return undefined;
    const worker = await tx.worker.findFirst({ where: { status: "idle", number: { lte: config.maxConcurrency } }, orderBy: { number: "asc" } });
    if (!worker) return undefined;
    const now = new Date();
    const workerResult = await tx.worker.updateMany({ where: { number: worker.number, status: "idle" }, data: { status: "running", currentTaskId: taskId, currentStage: "planning", startedAt: now } });
    if (workerResult.count !== 1) return undefined;
    const taskResult = await tx.gameTask.updateMany({ where: { id: taskId, status: "QUEUED", developedAt: null, interactiveTurnId: null }, data: { status: "DEVELOPING", stage: "planning", workerNumber: worker.number, startedAt: now, heartbeatAt: now, leaseUntil: new Date(now.getTime() + supervisorLeaseMs), styleIndex: task.styleIndex ?? now.getSeconds() % 3, attempt: { increment: 1 } } });
    if (taskResult.count !== 1) {
      await tx.worker.update({ where: { number: worker.number }, data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } });
      return undefined;
    }
    return { taskId, workerNumber: worker.number };
  });
}

export async function executeTask(taskId: string, runtime?: AgentRuntime) {
  const claimed = await claimTask(taskId);
  if (!claimed) return;
  const { workerNumber } = claimed;
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId }, include: { batch: true } });
  const workspace = path.resolve(task.workspacePath);
  let currentSessionId: string | undefined;
  let assetProvider: AssetProvider = "codex-imagegen";
  const heartbeat = setInterval(() => { void heartbeatGameTask(taskId, workerNumber).catch((error) => console.error("task heartbeat failed", error)); }, 15_000);
  heartbeat.unref();
  try {
    runtime ??= await createRuntime(task.sessionRuntime);
    assetProvider = await getAssetProvider();
    await addLog({ taskId, batchId: task.batchId, workerNumber, category: "worker", stage: "planning", message: `Worker ${workerNumber} 开始 ${task.batch.code}/Game-${String(task.gameNumber).padStart(3, "0")}` });
    await checkControl(taskId);
    await mkdir(path.join(workspace, "reports"), { recursive: true });

    if (task.rebuildRequested) {
      await validateGameRoot(workspace);
      await stage(taskId, workerNumber, "BUILDING", "manual_rebuild", 65);
      const build = await runBuild(workspace);
      await writeFile(path.join(workspace, "reports", "manual-rebuild-report.md"), build.report);
      if (!build.passed) throw new Error("手动会话后的构建失败，请查看 manual-rebuild-report.md 并继续修复。");
      await checkControl(taskId);
      await prisma.gameTask.updateMany({ where: { id: taskId, status: "BUILDING" }, data: { status: "READY_FOR_REVIEW", stage: "ready_for_batch_review", developedAt: new Date(), rebuildRequested: false, progress: 72, workerNumber: null, heartbeatAt: null, leaseUntil: null } });
      return;
    }

    if (task.regenerateAssetId) {
      const asset = await prisma.assetGeneration.findUniqueOrThrow({ where: { id: task.regenerateAssetId } });
      if (asset.taskId !== taskId) throw new Error("Asset belongs to another game.");
      await stage(taskId, workerNumber, "ASSET_GENERATION", "asset_regeneration", 25);
      const assetTask = attachSessionPersistence(buildAgentTask(task, workspace, "assets", undefined, task.sessionRuntime === runtime.id ? task.sessionId ?? undefined : undefined, assetProvider), taskId, workspace, runtime.id);
      const generated = await generateCliAssets(runtime, assetTask, normalizeAssetRequests([{ id: asset.assetId, prompt: asset.prompt }]));
      currentSessionId = generated.result.sessionId;
      await persistSessionId(taskId, workspace, currentSessionId, runtime.id);
      await logAgent(taskId, task.batchId, workerNumber, "asset_regeneration", generated.result);
      await checkControl(taskId);
      await validateGameRoot(workspace);
      await stage(taskId, workerNumber, "BUILDING", "build", 65);
      const build = await runBuild(workspace);
      await writeFile(path.join(workspace, "reports", "asset-regeneration-build.md"), build.report);
      if (!build.passed) throw new Error("Asset regeneration build failed.");
      await checkControl(taskId);
      await prisma.gameTask.updateMany({ where: { id: taskId, status: "BUILDING" }, data: { status: "READY_FOR_REVIEW", stage: "ready_for_batch_review", developedAt: new Date(), progress: 72, regenerateAssetId: null, workerNumber: null, heartbeatAt: null, leaseUntil: null } });
      return;
    }

    await stage(taskId, workerNumber, "DEVELOPING", "planning", 5);
    const planTask = attachSessionPersistence(buildAgentTask(task, workspace, "plan", undefined, task.sessionRuntime === runtime.id ? task.sessionId ?? undefined : undefined, assetProvider), taskId, workspace, runtime.id);
    currentSessionId = await runtime.createSession(planTask);
    await prisma.gameTask.update({ where: { id: taskId }, data: { runtimeMode: runtime.id } });
    const planResult = await runtime.executeTask(planTask, currentSessionId);
    currentSessionId = planResult.sessionId;
    if (!runtime.simulation && !currentSessionId) throw new Error("CLI did not emit a verified session ID");
    if (currentSessionId) await persistSessionId(taskId, workspace, currentSessionId, runtime.id);
    planTask.sessionId = currentSessionId;
    await logAgent(task.id, task.batchId, workerNumber, "planning", planResult);
    if (planResult.exitCode !== 0) throw new Error(`Agent planning failed (${planResult.exitCode}): ${tail(planResult.output)}`);
    const plan = await readAgentPlan(workspace);
    if (runtime.simulation) {
      await markAttention(taskId, `模拟模式只记录规划，不生成游戏，也不能作为真实 AI 生产或审核通过证据。`);
      return;
    }

    await checkControl(taskId);
    await stage(taskId, workerNumber, "ASSET_GENERATION", "asset_generation", 20);
    const requests = plan.assetRequests ?? plan.assets ?? [];
    if (!Array.isArray(requests) || requests.length === 0) throw new Error("Planning stage must produce at least one ImageGen asset request.");
    const assetTask = attachSessionPersistence(buildAgentTask(task, workspace, "assets", undefined, currentSessionId, assetProvider), taskId, workspace, runtime.id);
    const generated = await generateCliAssets(runtime, assetTask, normalizeAssetRequests(requests));
    currentSessionId = generated.result.sessionId;
    await persistSessionId(taskId, workspace, currentSessionId, runtime.id);
    await logAgent(task.id, task.batchId, workerNumber, "asset_generation", generated.result);
    await addLog({ taskId, batchId: task.batchId, workerNumber, category: "imagegen", stage: "asset_generation", message: `${assetProvider} 素材生成完成，已验证 ${generated.assets.length} 个独立素材文件与生成记录。`, details: generated.assets.map(({ assetId, provider, status }) => ({ assetId, provider, status })) });

    await checkControl(taskId);
    await stage(taskId, workerNumber, "DEVELOPING", "development", 35);
    const developTask = attachSessionPersistence(buildAgentTask(task, workspace, "develop", undefined, currentSessionId, assetProvider), taskId, workspace, runtime.id);
    currentSessionId = await runtime.createSession(developTask);
    const devResult = await runtime.executeTask(developTask, currentSessionId);
    currentSessionId = devResult.sessionId;
    if (currentSessionId) await persistSessionId(taskId, workspace, currentSessionId, runtime.id);
    await logAgent(task.id, task.batchId, workerNumber, "development", devResult);
    if (devResult.exitCode !== 0) throw new Error(`Agent development failed (${devResult.exitCode}): ${tail(devResult.output)}`);
    await validateGameRoot(workspace);

    await checkControl(taskId);
    await stage(taskId, workerNumber, "BUILDING", "build", 65);
    const build = await runBuild(workspace);
    await writeFile(path.join(workspace, "reports", "build-report.md"), build.report, "utf8");
    await addLog({ taskId, batchId: task.batchId, workerNumber, category: "build", stage: "build", level: build.passed ? "info" : "error", message: build.report.slice(-3000) });
    if (!build.passed) throw new Error("Game build failed. See reports/build-report.md.");

    await checkControl(taskId);
    const ready = await prisma.gameTask.updateMany({
      where: { id: taskId, status: "BUILDING", developedAt: null },
      data: { status: "READY_FOR_REVIEW", stage: "ready_for_batch_review", progress: 72, developedAt: new Date(), workerNumber: null, heartbeatAt: null, leaseUntil: null },
    });
    if (ready.count !== 1) throw new Error("Game development did not reach the batch review checkpoint.");
    await addLog({ taskId, batchId: task.batchId, workerNumber, category: "stage", stage: "ready_for_batch_review", message: "开发与构建完成；等待本批次全部游戏完成后统一审核。" });
  } catch (error) {
    const taskNow = await prisma.gameTask.findUnique({ where: { id: taskId } });
    if (error instanceof WorkflowPausedError || taskNow?.status === "CANCELLED" || taskNow?.status === "PASSED" || taskNow?.status === "READY_FOR_REVIEW") return;
    const message = error instanceof Error ? error.message : String(error);
    const attemptsRemain = (taskNow?.attempt ?? 0) < 4;
    const needsAttention = task.rebuildRequested || message.includes("Image generation is not enabled for this group") || (taskNow?.repairAttempts ?? 0) >= config.maxRepairs || !attemptsRemain;
    await prisma.gameTask.updateMany({ where: { id: taskId, status: { notIn: ["CANCELLED", "PASSED"] } }, data: { status: needsAttention ? "NEEDS_ATTENTION" : "QUEUED", stage: needsAttention ? "failed" : "retry_wait", lastError: message, finishedAt: needsAttention ? new Date() : null, workerNumber: null } });
    await addLog({ taskId, batchId: task.batchId, workerNumber, category: "error", stage: "failed", level: "error", message, details: { sessionId: currentSessionId } });
    if (!needsAttention) throw error;
  } finally {
    clearInterval(heartbeat);
    await prisma.worker.update({ where: { number: workerNumber }, data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } }).catch(() => undefined);
    await refreshBatchCounts(task.batchId).catch(() => undefined);
    await enqueueBatchReviewIfReady(task.batchId).catch(() => undefined);
    notifyDashboard();
  }
}

const supervisorLeaseMs = 60_000;

export async function executeBatchReview(batchId: string, owner = `review-${process.pid}-${randomUUID()}`, runtime?: AgentRuntime) {
  const claimed = await claimBatchSupervisor(batchId, owner);
  if (!claimed) return;
  const { batch, workerNumber } = claimed;
  let currentTaskId: string | undefined;
  const heartbeat = setInterval(() => {
    const now = new Date();
    void Promise.all([
      prisma.batch.updateMany({
        where: { id: batchId, supervisorOwner: owner, pipelineStage: { in: ["review", "archive"] } },
        data: { supervisorHeartbeatAt: now, supervisorLeaseUntil: new Date(now.getTime() + supervisorLeaseMs) },
      }),
      currentTaskId ? heartbeatGameTask(currentTaskId, workerNumber) : Promise.resolve(),
    ]).catch(() => undefined);
  }, 15_000);
  heartbeat.unref();

  try {
    await addLog({ batchId, category: "supervisor", stage: "review", message: `${batch.code} 全部 ${batch.targetCount} 款已开发并构建，批次统一审核开始。` });
    while (true) {
      await checkBatchSupervisorControl(batchId, workerNumber);
      const tasks = await prisma.gameTask.findMany({ where: { batchId }, orderBy: { gameNumber: "asc" } });
      if (tasks.length !== batch.targetCount || !isDevelopmentComplete(batch.targetCount, tasks)) {
        await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: owner }, data: { supervisorStatus: "waiting", supervisorLastError: "批次游戏开发检查未满足；监督器将在后续协调周期重试。" } });
        return;
      }
      const task = nextReviewTask(tasks);
      if (!task) break;
      currentTaskId = task.id;
      await prisma.worker.update({ where: { number: workerNumber }, data: { status: "running", currentTaskId: task.id, currentStage: "audit", startedAt: new Date() } });
      await prisma.gameTask.updateMany({ where: { id: task.id, status: { in: ["READY_FOR_REVIEW", "AUDITING", "REPAIRING"] } }, data: { status: "AUDITING", stage: "audit", workerNumber, progress: Math.max(task.progress, 75), heartbeatAt: new Date(), leaseUntil: new Date(Date.now() + supervisorLeaseMs) } });
      const reviewResult = await reviewAndRepairTask(task, batch, workerNumber, runtime ?? await createRuntime(task.sessionRuntime));
      await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: owner }, data: { reviewCursor: task.gameNumber, supervisorHeartbeatAt: new Date(), supervisorLeaseUntil: new Date(Date.now() + supervisorLeaseMs), supervisorLastError: reviewResult === "PASSED" ? null : `Game-${String(task.gameNumber).padStart(3, "0")} 需要人工处理` } });
      await prisma.worker.update({ where: { number: workerNumber }, data: { status: "running", currentTaskId: null, currentStage: "batch_review" } });
      currentTaskId = undefined;
    }

    const latest = await prisma.gameTask.findMany({ where: { batchId }, orderBy: { gameNumber: "asc" } });
    if (!canArchiveBatch(batch.targetCount, latest)) {
      await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: owner }, data: { supervisorStatus: "needs_attention", supervisorLastError: "批次审核存在失败或未验证项；批次保持未完成状态。" } });
      await addLog({ batchId, category: "supervisor", stage: "needs_attention", level: "warn", message: "批次统一审核未全部通过；未完成批次归档。" });
      return;
    }
    await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: owner }, data: { pipelineStage: "archive", supervisorStatus: "running" } });
    await archiveBatchGames(latest, batch.code, batchId);
    await writeBatchFiles(batch.code, batchId, latest.at(-1)!.id);
    const summaryExists = await access(path.join(config.productionRoot, batch.code, "batch-summary.md")).then(() => true, () => false);
    if (!summaryExists) throw new Error("Batch review passed, but the batch archive boundary did not produce summary files.");
    await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: owner }, data: { pipelineStage: "complete", supervisorStatus: "complete", supervisorLastError: null, completedAt: new Date() } });
    await addLog({ batchId, category: "supervisor", stage: "complete", message: `${batch.code} 全部游戏通过统一审核并完成目录归档。` });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (currentTaskId) {
      await prisma.gameTask.updateMany({ where: { id: currentTaskId, status: { in: ["AUDITING", "REPAIRING"] } }, data: { status: "READY_FOR_REVIEW", stage: "review_retry_wait", workerNumber: null, lastError: message } }).catch(() => undefined);
    }
    await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: owner }, data: { supervisorStatus: "waiting", supervisorLastError: message } });
    await addLog({ batchId, taskId: currentTaskId, workerNumber, category: "supervisor", stage: "retry", level: "error", message });
    throw error;
  } finally {
    clearInterval(heartbeat);
    await prisma.worker.update({ where: { number: workerNumber }, data: { status: "idle", currentTaskId: null, currentStage: null, startedAt: null } }).catch(() => undefined);
    await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: owner }, data: { supervisorOwner: null, supervisorLeaseUntil: null } }).catch(() => undefined);
    await refreshBatchCounts(batchId).catch(() => undefined);
    notifyDashboard();
  }
}

async function claimBatchSupervisor(batchId: string, owner: string) {
  return prisma.$transaction(async (tx) => {
    const batch = await tx.batch.findUnique({ where: { id: batchId }, include: { tasks: { select: { gameNumber: true, status: true, developedAt: true } } } });
    if (!batch || ["complete", "development"].includes(batch.pipelineStage) && !isDevelopmentComplete(batch.targetCount, batch.tasks)) return undefined;
    if (!isDevelopmentComplete(batch.targetCount, batch.tasks)) return undefined;
    const now = new Date();
    const lease = await tx.batch.updateMany({
      where: {
        id: batchId,
        pipelineStage: { in: ["development", "review", "archive"] },
        supervisorStatus: { not: "complete" },
        OR: [{ supervisorLeaseUntil: null }, { supervisorLeaseUntil: { lt: now } }, { supervisorOwner: owner }],
      },
      data: {
        pipelineStage: "review",
        supervisorStatus: "running",
        supervisorOwner: owner,
        supervisorHeartbeatAt: now,
        supervisorLeaseUntil: new Date(now.getTime() + supervisorLeaseMs),
        supervisorAttempt: { increment: 1 },
        supervisorLastError: null,
      },
    });
    if (lease.count !== 1) return undefined;
    const worker = await tx.worker.findFirst({ where: { status: "idle" }, orderBy: { number: "asc" } });
    if (!worker) {
      await tx.batch.update({ where: { id: batchId }, data: { supervisorStatus: "waiting", supervisorOwner: null, supervisorLeaseUntil: null } });
      return undefined;
    }
    const occupied = await tx.worker.updateMany({ where: { number: worker.number, status: "idle" }, data: { status: "running", currentTaskId: null, currentStage: "batch_review", startedAt: now } });
    if (occupied.count !== 1) {
      await tx.batch.update({ where: { id: batchId }, data: { supervisorStatus: "waiting", supervisorOwner: null, supervisorLeaseUntil: null } });
      return undefined;
    }
    return { batch, workerNumber: worker.number };
  });
}

async function reviewAndRepairTask(task: Awaited<ReturnType<typeof prisma.gameTask.findMany>>[number], batch: { id: string; code: string }, workerNumber: number, runtime: AgentRuntime): Promise<"PASSED" | "NEEDS_ATTENTION"> {
  let current = await prisma.gameTask.findUniqueOrThrow({ where: { id: task.id } });
  const stagingDirectory = path.resolve(current.workspacePath);
  const archiveDirectory = path.join(config.productionRoot, batch.code, `Game-${String(current.gameNumber).padStart(3, "0")}`);
  const workspaceExists = await access(stagingDirectory).then(() => true, () => false);
  const archiveExists = await access(archiveDirectory).then(() => true, () => false);
  if (current.reviewStatus === "PASS" && archiveExists && !workspaceExists) {
    await markReviewPassed(current.id);
    return "PASSED";
  }
  const workspace = workspaceExists ? stagingDirectory : archiveDirectory;
  if (!await access(workspace).then(() => true, () => false)) throw new Error(`Review workspace is missing for ${current.id}`);

  let audit = await runAudit(workspace, current.id);
  await checkBatchSupervisorControl(batch.id, workerNumber);
  const repairLimit = Number((await prisma.setting.findUnique({ where: { key: "maxRepairAttempts" } }))?.value ?? config.maxRepairs);
  while (audit.status === "FAIL" && current.repairAttempts < repairLimit) {
    await checkBatchSupervisorControl(batch.id, workerNumber);
    const nextRepairCount = current.repairAttempts + 1;
    await stage(current.id, workerNumber, "REPAIRING", "repair", Math.min(94, 80 + nextRepairCount * 4), { repairAttempts: nextRepairCount });
    const repairTask = attachSessionPersistence(buildAgentTask(current, workspace, "repair", audit.report, current.sessionRuntime === runtime.id ? current.sessionId ?? undefined : undefined, await getAssetProvider()), current.id, workspace, runtime.id);
    const sessionId = await runtime.createSession(repairTask);
    const result = await runtime.executeTask(repairTask, sessionId);
    if (result.sessionId) await persistSessionId(current.id, workspace, result.sessionId, runtime.id);
    await logAgent(current.id, batch.id, workerNumber, "repair", result);
    if (result.exitCode !== 0) throw new Error(`Agent repair failed: ${tail(result.output)}`);
    const build = await runBuild(workspace);
    await writeFile(path.join(workspace, "reports", `repair-build-${nextRepairCount}.md`), build.report, "utf8");
    if (!build.passed) throw new Error(`Repair build failed: ${build.report.slice(-2000)}`);
    await checkBatchSupervisorControl(batch.id, workerNumber);
    current = await prisma.gameTask.findUniqueOrThrow({ where: { id: current.id } });
    audit = await runAudit(workspace, current.id, nextRepairCount);
    await checkBatchSupervisorControl(batch.id, workerNumber);
  }
  if (audit.status !== "PASS") {
    const reason = audit.status === "FAIL" ? `自动修复达到上限 ${repairLimit} 次或审核仍有失败。` : "审核证据不足，不能标记通过。";
    await markReviewAttention(current.id, reason, audit.status, audit.report);
    await addLog({ taskId: current.id, batchId: batch.id, workerNumber, category: "review", stage: "needs_attention", level: "warn", message: reason });
    return "NEEDS_ATTENTION";
  }

  await checkBatchSupervisorControl(batch.id, workerNumber);
  const live = await prisma.gameTask.findUniqueOrThrow({ where: { id: current.id } });
  if (live.status === "CANCELLED") throw new TaskCancelledError();
  await writeFile(path.join(workspace, "review-report.md"), audit.report, "utf8");
  await markReviewPassed(current.id);
  await addLog({ taskId: current.id, batchId: batch.id, workerNumber, category: "review", stage: "passed", message: `${batch.code}/Game-${String(current.gameNumber).padStart(3, "0")} 已通过批次统一审核，等待整批审核完成后归档。` });
  return "PASSED";
}

async function markReviewPassed(taskId: string) {
  const result = await prisma.gameTask.updateMany({
    where: { id: taskId, status: { not: "CANCELLED" } },
    data: { status: "PASSED", stage: "review_passed_waiting_batch", progress: 98, reviewStatus: "PASS", finishedAt: new Date(), workerNumber: null },
  });
  if (result.count !== 1) throw new TaskCancelledError();
}

async function archiveBatchGames(tasks: Awaited<ReturnType<typeof prisma.gameTask.findMany>>, batchCode: string, batchId: string) {
  for (const task of tasks) {
    if (task.status !== "PASSED" || task.reviewStatus !== "PASS") throw new Error(`Refusing to archive a non-passing task: ${task.id}`);
    const stagingDirectory = path.resolve(task.workspacePath);
    const finalDirectory = path.join(config.productionRoot, batchCode, `Game-${String(task.gameNumber).padStart(3, "0")}`);
    const inStaging = await access(stagingDirectory).then(() => true, () => false);
    const inFinal = await access(finalDirectory).then(() => true, () => false);
    if (inStaging && inFinal && stagingDirectory !== path.resolve(finalDirectory)) throw new Error(`Both staging and final game directories exist: ${finalDirectory}`);
    if (inStaging && stagingDirectory !== path.resolve(finalDirectory)) {
      await mkdir(path.dirname(finalDirectory), { recursive: true });
      await rename(stagingDirectory, finalDirectory);
    } else if (!inFinal) {
      throw new Error(`No reviewed game directory remains for ${task.id}`);
    }
    await prisma.gameTask.updateMany({ where: { id: task.id, status: "PASSED", reviewStatus: "PASS" }, data: { workspacePath: finalDirectory, artifactPath: finalDirectory, progress: 100, stage: "passed" } });
    await addLog({ taskId: task.id, batchId, category: "archive", stage: "passed", message: `${batchCode}/Game-${String(task.gameNumber).padStart(3, "0")} 已在整批审核通过后归档。` });
  }
}

async function markReviewAttention(taskId: string, message: string, status: "FAIL" | "UNVERIFIED", details: string) {
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  const report = ["# Manual attention required", "", message, "", details].join("\n");
  const reportPath = path.join(task.workspacePath, "review-report.md");
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, report, "utf8");
  await prisma.gameTask.update({ where: { id: taskId }, data: { status: "NEEDS_ATTENTION", stage: "review_needs_attention", progress: 100, reviewStatus: status, lastError: message, finishedAt: new Date(), workerNumber: null } });
}

async function checkBatchSupervisorControl(batchId: string, workerNumber: number) {
  while (true) {
    const [control, batch] = await Promise.all([
      prisma.workflowControl.findUnique({ where: { id: 1 } }),
      prisma.batch.findUnique({ where: { id: batchId }, select: { supervisorOwner: true } }),
    ]);
    if (!batch?.supervisorOwner) throw new Error("Batch supervisor lease was lost.");
    if (!control?.paused) {
      await prisma.batch.updateMany({ where: { id: batchId, supervisorStatus: "paused" }, data: { supervisorStatus: "running" } });
      await prisma.worker.updateMany({ where: { number: workerNumber, status: "paused" }, data: { status: "running" } });
      return;
    }
    await prisma.batch.updateMany({ where: { id: batchId, supervisorOwner: batch.supervisorOwner }, data: { supervisorStatus: "paused" } });
    await prisma.worker.updateMany({ where: { number: workerNumber }, data: { status: "paused" } });
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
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
        const statuses: Record<string, string> = { planning: "DEVELOPING", development: "DEVELOPING", asset_generation: "ASSET_GENERATION", build: "BUILDING", audit: "AUDITING", repair: "REPAIRING" };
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

async function stage(taskId: string, workerNumber: number, status: "DEVELOPING" | "ASSET_GENERATION" | "BUILDING" | "AUDITING" | "REPAIRING", stageName: string, progress: number, extra: Record<string, unknown> = {}) {
  const updated = await prisma.gameTask.updateMany({ where: { id: taskId, status: { not: "CANCELLED" } }, data: { status, stage: stageName, progress, ...extra } });
  if (updated.count !== 1) throw new TaskCancelledError();
  await prisma.worker.update({ where: { number: workerNumber }, data: { currentStage: stageName, status: "running" } });
  const task = await prisma.gameTask.findUnique({ where: { id: taskId }, select: { batchId: true } });
  await addLog({ taskId, batchId: task?.batchId, workerNumber, category: "stage", stage: stageName, message: `进入阶段 ${stageName}（${progress}%）。` });
}

function buildAgentTask(task: { id: string; ideaId: string; ideaDescription: string; styleIndex: number | null }, workspace: string, stageName: AgentTask["stage"], failureContext?: string, sessionId?: string, assetProvider?: AssetProvider): AgentTask {
  return { taskId: task.id, ideaId: task.ideaId, idea: task.ideaDescription, styleIndex: task.styleIndex ?? 0, workspace, stage: stageName, assetProvider, failureContext, sessionId };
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
    // Full events are persisted to reports/sessions; DB activity is sampled for the dashboard.
    if (Date.now() - lastLogAt < 1000 && event.type !== "session" && event.type !== "status") return;
    lastLogAt = Date.now();
    const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId }, select: { batchId: true, workerNumber: true } });
    await addLog({ taskId, batchId: task.batchId, workerNumber: task.workerNumber, category: "agent", stage: agentTask.stage, message: event.text.slice(-4000), level: event.type === "stderr" ? "warn" : "info", details: { runtime: runtimeId, eventType: event.type } });
  };
  return agentTask;
}

async function persistSessionId(taskId: string, workspace: string, sessionId: string, runtime: string) {
  await prisma.gameTask.update({ where: { id: taskId }, data: { sessionId, sessionRuntime: runtime, runtimeMode: runtime } });
  await mkdir(path.join(workspace, "reports"), { recursive: true });
  await writeFile(path.join(workspace, "reports", "agent-session.json"), JSON.stringify({ sessionId, persistedAt: new Date().toISOString(), runtime, workspace, environment: "local-inherited" }, null, 2), "utf8");
}

async function readAgentPlan(workspace: string): Promise<{ assetRequests?: Array<{ id?: string; prompt?: string }>; assets?: Array<{ id?: string; prompt?: string }> }> {
  const candidates = ["reports/agent-plan.json", "asset-request.json", "reports/asset-request.json"];
  for (const rel of candidates) {
    try {
      const value = JSON.parse(await readFile(path.join(workspace, rel), "utf8"));
      return Array.isArray(value) ? { assetRequests: value } : value;
    } catch { /* Try the next canonical location. */ }
  }
  throw new Error("Planning stage did not produce valid agent-plan.json or asset-request.json");
}

async function validateGameRoot(workspace: string) {
  for (const relative of ["index.html", "manifest.json", "icon.png", "asset_map.json", "game_config.json", "game-config.json", "cover/poster.jpg"]) {
    await access(path.join(workspace, relative)).catch(() => { throw new Error(`Missing required game file: ${relative}`); });
  }
}

async function runBuild(workspace: string) {
  const packageJson = await readFile(path.join(workspace, "package.json"), "utf8").then((value) => JSON.parse(value)).catch(() => undefined);
  if (!packageJson) return { passed: true, report: "No package.json supplied. Static HTML package build: no compilation step required.\n" };
  const install = await runProcess("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], workspace, 5 * 60_000);
  if (install.code !== 0) return { passed: false, report: `npm ci failed\n${install.output}` };
  const build = await runProcess("npm", ["run", "build", "--if-present"], workspace, 5 * 60_000);
  return { passed: build.code === 0, report: `npm run build exit=${build.code}\n${build.output}` };
}

async function runAudit(workspace: string, taskId: string, attempt = 0): Promise<{ status: "PASS" | "FAIL" | "UNVERIFIED"; passed: boolean; evidenceComplete: boolean; report: string }> {
  await stage(taskId, (await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } })).workerNumber!, "AUDITING", "audit", 75 + attempt);
  let auditSequence = (await prisma.gameTask.update({ where: { id: taskId }, data: { auditAttempts: { increment: 1 } }, select: { auditAttempts: true } })).auditAttempts;
  let attemptReportPath = path.join(workspace, "reports", `audit-attempt-${auditSequence}.md`);
  while (await access(attemptReportPath).then(() => true, () => false)) {
    auditSequence = (await prisma.gameTask.update({ where: { id: taskId }, data: { auditAttempts: { increment: 1 } }, select: { auditAttempts: true } })).auditAttempts;
    attemptReportPath = path.join(workspace, "reports", `audit-attempt-${auditSequence}.md`);
  }
  const skillRoot = path.join(config.skillsRoot, "h5-mobile-game-production");
  const auditRoot = path.join(config.logRoot, "evidence", taskId, `attempt-${auditSequence}`);
  await mkdir(auditRoot, { recursive: true });
  const python = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");
  const packageScript = path.join(skillRoot, "scripts", "audit_h5_package.py");
  const syntaxScript = path.join(skillRoot, "scripts", "js_syntax_check.py");
  const auditWorkflow = path.join(config.skillsRoot, "h5-package-audit-workflow");
  const harnessScript = path.join(auditWorkflow, "scripts", "harness", "run-harness.mjs");
  const gateScript = path.join(auditWorkflow, "scripts", "harness", "gate.mjs");
  const staticScan = await runProcess(python, [packageScript, workspace, "--report", path.join(auditRoot, "package-audit.md")], skillRoot, 120_000);
  const syntax = await runProcess(python, [syntaxScript, workspace], skillRoot, 120_000);
  const gameList = path.basename(workspace);
  const officialAudit = await runOfficialPackageAudit(workspace, auditWorkflow, auditRoot);
  const harnessOutput = path.join(auditRoot, "harness");
  const harnessRun = await runProcess(process.execPath, [harnessScript, "--root", workspace, "--marker", gameList, "--out", harnessOutput], auditWorkflow, 10 * 60_000);
  const harnessVerdict = await runProcess(process.execPath, [gateScript, path.join(harnessOutput, "harness-verdict.json")], auditWorkflow, 120_000);
  let harnessStatus = "unavailable";
  try {
    const parsed = JSON.parse(harnessVerdict.output);
    harnessStatus = String(parsed.verdict ?? parsed.status ?? "unavailable").toUpperCase();
  } catch { /* Keep the evidence gap explicit if the gate emitted no JSON. */ }
  const hardFailure = staticScan.code === 1 || syntax.code === 1 || officialAudit.status === "FAIL" || harnessRun.code === 1 || harnessVerdict.code === 1 || harnessStatus === "FAIL";
  const evidenceComplete = staticScan.code === 0 && syntax.code === 0 && officialAudit.status === "PASS" && harnessRun.code === 0 && harnessVerdict.code === 0 && harnessStatus === "PASS";
  const status = hardFailure ? "FAIL" : evidenceComplete ? "PASS" : "UNVERIFIED";
  const report = [
    `# Package audit attempt ${auditSequence}`,
    "",
    `Result: ${status}`,
    "",
    `- Development skill package scan: ${label(staticScan.code)}\n- JavaScript syntax: ${label(syntax.code)}\n- Official package audit workflow: ${officialAudit.status}\n- Harness run: ${label(harnessRun.code)}\n- Harness gate: ${label(harnessVerdict.code)} (${harnessStatus})`,
    "",
    "A PASS requires formal package-audit Skill evidence, the development Skill checks, and a passing gameplay Harness. Missing tool or browser evidence remains UNVERIFIED.",
    "",
    `External evidence: ${auditRoot}`,
    "",
    "## Evidence output",
    "",
    "```text",
    `DEVELOPMENT-SKILL-STATIC\n${staticScan.output.slice(-4000)}\nSYNTAX\n${syntax.output.slice(-2000)}\nOFFICIAL-AUDIT\n${officialAudit.summary ? JSON.stringify(officialAudit.summary, null, 2).slice(-8000) : officialAudit.error}\nHARNESS\n${harnessRun.output.slice(-4000)}\nGATE\n${harnessVerdict.output.slice(-4000)}`,
    "```",
  ].join("\n");
  await writeFile(attemptReportPath, report, "utf8");
  await writeFile(path.join(workspace, "review-report.md"), report, "utf8");
  await prisma.gameTask.update({ where: { id: taskId }, data: { reviewStatus: status } });
  await addLog({ taskId, category: "audit", stage: "audit", level: status === "PASS" ? "info" : status === "UNVERIFIED" ? "warn" : "error", message: report });
  return { status, passed: status === "PASS", evidenceComplete, report };
}

async function runOfficialPackageAudit(workspace: string, auditWorkflow: string, auditRoot: string): Promise<{ status: "PASS" | "FAIL" | "UNVERIFIED"; summary?: Record<string, unknown>; error?: string }> {
  const sourceScripts = path.join(auditWorkflow, "scripts");
  const sourceEntry = path.join(sourceScripts, "Invoke-H5PackageAudit.ps1");
  const runnerWorkflow = path.join(auditRoot, "runtime-adapter", "h5-package-audit-workflow");
  const runnerScripts = path.join(runnerWorkflow, "scripts");
  const runnerEntry = path.join(runnerScripts, "Invoke-H5PackageAudit.ps1");
  const outputRoot = path.join(auditRoot, "official-results");
  await mkdir(path.dirname(runnerScripts), { recursive: true });
  await cp(sourceScripts, runnerScripts, { recursive: true });

  const source = await readFile(sourceEntry, "utf8");
  const originalHash = createHash("sha256").update(source).digest("hex");
  const incompatibleCount = "($officialFound | Where-Object { $_ -like '*creator-packaging-report*' }).Count";
  const compatibleCount = "@($officialFound | Where-Object { $_ -like '*creator-packaging-report*' }).Count";
  let compatibilityPatchApplied = false;
  let adapted = source;
  if (source.includes(incompatibleCount)) {
    adapted = source.replace(incompatibleCount, compatibleCount);
    compatibilityPatchApplied = true;
  } else if (!source.includes(compatibleCount)) {
    return { status: "UNVERIFIED", error: "The retained audit orchestrator has an unrecognized PowerShell count expression; no compatibility change was applied." };
  }
  await writeFile(runnerEntry, adapted, "utf8");
  const officialDocsRoot = path.join(auditWorkflow, "official-docs", "reference_source");
  const result = await runProcess(process.env.PWSH_BIN || "pwsh", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", runnerEntry,
    "-TargetRoot", workspace,
    "-OutputRoot", outputRoot,
    "-OfficialDocsRoot", officialDocsRoot,
    "-MainLimitBytes", "20971520",
  ], auditRoot, 10 * 60_000);
  const summaryPath = path.join(outputRoot, "summary.json");
  await writeFile(path.join(auditRoot, "audit-runtime-adapter.json"), JSON.stringify({
    adapter: "server-side temporary copy of h5-package-audit-workflow/scripts",
    retainedSkillEntry: sourceEntry,
    retainedEntrySha256: originalHash,
    temporaryEntry: runnerEntry,
    powerShellCompatibilityChange: compatibilityPatchApplied ? "Wrap the official-document filter result in @() before reading Count for PowerShell 7 strict mode." : "No change was needed; the retained entry already has the compatible count expression.",
    retainedSourceModified: false,
  }, null, 2), "utf8");
  try {
    const summary = JSON.parse(await readFile(summaryPath, "utf8")) as Record<string, unknown>;
    const gameResults = Array.isArray(summary.games) ? summary.games as Array<Record<string, unknown>> : [];
    const gameStatus = gameResults.length === 1 ? String(gameResults[0]?.status ?? "") : "";
    const officialEvidence = summary.officialEvidence as { complete?: boolean } | undefined;
    if (summary.status === "FAIL" || gameStatus === "FAIL") return { status: "FAIL", summary };
    if (result.code === 0 && summary.status === "PASS" && gameStatus === "PASS" && officialEvidence?.complete === true) return { status: "PASS", summary };
    return { status: "UNVERIFIED", summary, error: result.code === 127 ? "PowerShell Core is unavailable." : `Official audit exit=${result.code}; evidence status=${String(summary.status)}.` };
  } catch {
    return { status: "UNVERIFIED", error: `Official audit did not produce summary.json (exit=${result.code}): ${result.output.slice(-2000)}` };
  }
}

function label(code: number) { return code === 0 ? "PASS" : code === 2 || code === 127 ? "UNAVAILABLE" : "FAIL"; }

async function markAttention(taskId: string, message: string, details?: string) {
  const task = await prisma.gameTask.findUniqueOrThrow({ where: { id: taskId } });
  const report = ["# Manual attention required", "", message, "", details ?? ""].join("\n");
  await mkdir(path.join(task.workspacePath, "reports"), { recursive: true });
  await writeFile(path.join(task.workspacePath, "review-report.md"), report, "utf8");
  await prisma.gameTask.update({ where: { id: taskId }, data: { status: "NEEDS_ATTENTION", stage: "needs_attention", progress: 100, reviewStatus: "UNVERIFIED", lastError: message, finishedAt: new Date(), workerNumber: null } });
  await addLog({ taskId, batchId: task.batchId, category: "review", stage: "needs_attention", level: "warn", message });
}

async function notifyStage(taskId: string, stageName: string, message: string, level: string) {
  const task = await prisma.gameTask.findUnique({ where: { id: taskId }, select: { batchId: true } });
  await addLog({ taskId, batchId: task?.batchId, category: "stage", stage: stageName, level, message });
}

async function logAgent(taskId: string, batchId: string, workerNumber: number, stageName: string, result: { mode: string; sessionId: string; exitCode: number; output: string; events: unknown[]; usage?: unknown }) {
  await addLog({ taskId, batchId, workerNumber, category: "agent", stage: stageName, level: result.exitCode === 0 ? "info" : "error", message: result.output.slice(-12000), details: { mode: result.mode, sessionId: result.sessionId, exitCode: result.exitCode, usage: result.usage, events: result.events.slice(-50) } });
}

async function writeBatchFiles(batchCode: string, batchId: string, completingTaskId: string) {
  const tasks = await prisma.gameTask.findMany({ where: { batchId }, orderBy: { gameNumber: "asc" } });
  if (tasks.some((task) => task.status !== "PASSED")) return;
  const batch = await prisma.batch.findUniqueOrThrow({ where: { id: batchId }, select: { targetCount: true } });
  const outputRoot = config.productionRoot;
  const batchDir = path.join(outputRoot, batchCode);
  const directEntries = await readdir(batchDir, { withFileTypes: true });
  const candidateGames = directEntries.filter((entry) => entry.isDirectory() && entry.name.startsWith("Game-"));
  const actualGameRoots: string[] = [];
  for (const entry of candidateGames) {
    const gameRoot = path.join(batchDir, entry.name);
    const hasIndex = await access(path.join(gameRoot, "index.html")).then(() => true, () => false);
    const hasManifest = await access(path.join(gameRoot, "manifest.json")).then(() => true, () => false);
    if (hasIndex && hasManifest) actualGameRoots.push(gameRoot);
  }
  const pendingDirectories = [batchDir];
  const zipFiles: string[] = [];
  while (pendingDirectories.length) {
    const directory = pendingDirectories.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const item = path.join(directory, entry.name);
      if (entry.isDirectory()) pendingDirectories.push(item);
      else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".zip") zipFiles.push(item);
    }
  }
  const boundary = {
    batchCode,
    expectedTaskCount: batch.targetCount,
    actualTaskCount: tasks.length,
    expectedGameRootCount: batch.targetCount,
    actualGameRootCount: actualGameRoots.length,
    zipFiles,
    status: tasks.length === batch.targetCount && actualGameRoots.length === batch.targetCount && zipFiles.length === 0 ? "PASS" : "FAIL",
    checkedAt: new Date().toISOString(),
  };
  const boundaryPath = path.join(config.logRoot, "evidence", batchId, "batch-boundary.json");
  await mkdir(path.dirname(boundaryPath), { recursive: true });
  await writeFile(boundaryPath, JSON.stringify(boundary, null, 2), "utf8");
  if (boundary.status !== "PASS") {
    await markAttention(completingTaskId, "批次目录边界检查失败：游戏目录数量不符，或发现 ZIP 文件。批次未归档。", JSON.stringify(boundary, null, 2));
    return;
  }
  const rows = [["game_number", "game_folder", "idea_id", "idea_description", "review_status"]];
  for (const task of tasks) rows.push([String(task.gameNumber), `Game-${String(task.gameNumber).padStart(3, "0")}`, task.ideaId, task.ideaDescription, task.reviewStatus ?? "PASS"]);
  const csv = rows.map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(",")).join("\r\n") + "\r\n";
  const generatedAssets = await prisma.assetGeneration.count({ where: { taskId: { in: tasks.map((task) => task.id) }, status: "generated", provider: "cli-imagegen-reported" } });
  const runtimeModes = [...new Set(tasks.map((task) => task.runtimeMode || "unknown"))].join(", ");
  const repairs = tasks.reduce((total, task) => total + task.repairAttempts, 0);
  const summary = `# ${batchCode} production summary\n\n- Target games: ${tasks.length}\n- Review-approved: ${tasks.filter((task) => task.reviewStatus === "PASS").length}\n- Agent runtime: ${runtimeModes}\n- CLI image assets with validated files and provenance manifests: ${generatedAssets}\n- Automatic repair attempts: ${repairs}\n- Batch boundary: PASS (${boundary.actualGameRootCount} game roots, no ZIP files)\n- Completed at: ${new Date().toISOString()}\n\nOnly games with formal package-audit, development-skill, and Harness evidence were archived.\n`;
  await writeFile(path.join(batchDir, "games-index.csv"), csv, "utf8");
  await writeFile(path.join(batchDir, "batch-summary.md"), summary, "utf8");
}

function tail(value: string) { return value.slice(-3000); }
