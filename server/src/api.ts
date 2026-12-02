import express from "express";
import path from "node:path";
import { readdir, stat } from "node:fs/promises";
import { scan3dModelLibrary } from "./assets-3d-library.js";
import { getAgentCatalogs } from "./catalogs.js";
import { getCliInstall, queueCliInstall } from "./cli-bridge/install.js";
import { config, validateConfig } from "./config.js";
import { prisma } from "./db.js";
import { liveEvents, subscribeDashboardEvents } from "./events.js";
import { dispatchHostMedia } from "./host-media.js";
import { readIdeasCsv } from "./ideas.js";
import {
  cancelTask,
  ensureRuntimeRows,
  getSettings,
  queueAssetRegeneration,
  rerunTask,
  retryTask,
  setWorkflowPaused,
  startProduction,
  updateSettings,
  type RerunMode,
} from "./production.js";
import { InvalidBatchPathError, resolveBatchPath } from "./safe-path.js";
import { getTaskSession, interruptSessionTurn, queueSessionMessage } from "./sessions.js";
import { inspectTaskWorkspace, locateTaskWorkspace, resolveTaskPreviewFile, summarizeTaskVisuals } from "./task-preview.js";
import { collectCleanGameFiles, createZipBuffer, type ZipInputEntry } from "./zip-export.js";

validateConfig();
await ensureRuntimeRows();
await scan3dModelLibrary().catch((err) => console.warn("Initial 3D library scan warning:", err));
const dashboardSubscriber = await subscribeDashboardEvents();

const app = express();
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "connected", runtime: config.agentMode, assetGeneration: "hybrid-2d-3d" });
  } catch (error) {
    res.status(503).json({ status: "error", message: messageOf(error) });
  }
});

app.get("/api/dashboard", async (_req, res) => {
  const [totalGames, grouped, currentBatch, rawWorkers, activity, control] = await Promise.all([
    prisma.gameTask.count(),
    prisma.gameTask.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.batch.findFirst({
      where: { status: { in: ["RUNNING", "PAUSED", "NEEDS_ATTENTION"] } },
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { tasks: true } } },
    }),
    prisma.worker.findMany({ orderBy: { number: "asc" } }),
    prisma.activityLog.findMany({
      take: 30,
      orderBy: { createdAt: "desc" },
      include: { task: { select: { gameNumber: true, gameSlug: true, batch: { select: { code: true } } } } },
    }),
    prisma.workflowControl.findUnique({ where: { id: 1 } }),
  ]);
  const counts = Object.fromEntries(grouped.map((entry) => [entry.status, entry._count._all]));
  const settings = await getSettings();
  const workers = await resolveWorkers(rawWorkers.filter((worker) => worker.number <= settings.maxConcurrency));
  const runtime = settings.runtimeStatus;
  res.json({
    stats: {
      totalGames,
      currentBatch: currentBatch?.code ?? null,
      completed: counts.PASSED ?? 0,
      queued: counts.QUEUED ?? 0,
      developing:
        (counts.DEVELOPING ?? 0) +
        (counts.ASSET_GENERATION ?? 0) +
        (counts.BUILDING ?? 0) +
        (counts.AUDITING ?? 0) +
        (counts.REPAIRING ?? 0),
      assets: counts.ASSET_GENERATION ?? 0,
      building: counts.BUILDING ?? 0,
      auditing: counts.AUDITING ?? 0,
      passed: counts.PASSED ?? 0,
      failed: (counts.FAILED ?? 0) + (counts.NEEDS_ATTENTION ?? 0),
      needsAttention: counts.NEEDS_ATTENTION ?? 0,
      maxConcurrency: settings.maxConcurrency,
    },
    workflowPaused: Boolean(control?.paused),
    currentBatch,
    workers,
    activity,
    simulation: runtime.simulation,
    runtimeMode: runtime.runtimeMode,
  });
});

app.get("/api/batches", async (_req, res) => {
  const batches = await prisma.batch.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { tasks: true } }, tasks: { select: { status: true } } },
  });
  res.json({
    batches: batches.map((batch) => ({
      ...batch,
      counts: countStatuses(batch.tasks.map((task) => task.status)),
      tasks: undefined,
    })),
  });
});

app.get("/api/ideas", async (req, res) => {
  const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(req.query.pageSize) || 25)));
  const query = typeof req.query.q === "string" ? req.query.q.trim().toLocaleLowerCase() : "";
  const status = typeof req.query.status === "string" ? req.query.status : "all";
  const [ideas, reservations] = await Promise.all([
    readIdeasCsv(config.ideasCsvPath),
    prisma.ideaReservation.findMany({ select: { ideaId: true, batchId: true, gameTaskId: true, reservedAt: true } }),
  ]);
  const reservationByIdea = new Map(reservations.map((reservation) => [reservation.ideaId, reservation]));
  const batchIds = [...new Set(reservations.map((reservation) => reservation.batchId))];
  const batches = await prisma.batch.findMany({ where: { id: { in: batchIds } }, select: { id: true, code: true } });
  const batchCodeById = new Map(batches.map((batch) => [batch.id, batch.code]));
  const presented = ideas.map((idea) => {
    const reservation = reservationByIdea.get(idea.id);
    const state = reservation ? "reserved" : idea.callCount === "0" ? "available" : "used";
    return {
      ...idea,
      state,
      reservation: reservation
        ? {
            batchId: reservation.batchId,
            batchCode: batchCodeById.get(reservation.batchId) ?? reservation.batchId,
            gameTaskId: reservation.gameTaskId,
            reservedAt: reservation.reservedAt,
          }
        : null,
    };
  });
  const filtered = presented.filter(
    (idea) =>
      (status === "all" || idea.state === status) &&
      (!query || `${idea.id} ${idea.description} ${idea.callCount}`.toLocaleLowerCase().includes(query)),
  );
  const counts = presented.reduce<Record<string, number>>(
    (result, idea) => {
      result[idea.state] = (result[idea.state] ?? 0) + 1;
      return result;
    },
    { available: 0, reserved: 0, used: 0 },
  );
  const start = (page - 1) * pageSize;
  res.json({
    source: config.ideasCsvPath,
    columns: ["序号", "创意描述", "调用次数"],
    total: filtered.length,
    page,
    pageSize,
    counts: { total: presented.length, ...counts },
    ideas: filtered.slice(start, start + pageSize),
  });
});

app.get("/api/batches/:id", async (req, res) => {
  const batch = await prisma.batch.findFirst({
    where: { OR: [{ id: req.params.id }, { code: req.params.id }] },
    include: { tasks: { orderBy: { gameNumber: "asc" } } },
  });
  if (!batch) return res.status(404).json({ error: "Batch not found" });
  res.json({ batch, tasks: batch.tasks });
});

app.post("/api/production/start", async (req, res) => {
  try {
    const body = req.body ?? {};
    const hasCustomOptions = body.mode || body.ideaIds || body.customIdeas || body.styleIndex !== undefined || body.renderMode;
    const result = await startProduction(hasCustomOptions ? body : body.batchSize);
    res.status(201).json(result);
  } catch (error) {
    if (error instanceof Error && "available" in error && "required" in error) {
      return res.status(409).json({
        error: messageOf(error),
        available: Number(error.available),
        required: Number(error.required),
      });
    }
    res.status(400).json({ error: messageOf(error) });
  }
});

app.post("/api/production/pause", async (_req, res) => {
  await setWorkflowPaused(true);
  res.json({ paused: true, message: "生产队列已暂停" });
});

app.post("/api/production/resume", async (_req, res) => {
  await setWorkflowPaused(false);
  res.json({ paused: false, message: "生产队列已恢复" });
});

app.get("/api/tasks", async (req, res) => {
  const batchId = typeof req.query.batchId === "string" ? req.query.batchId : undefined;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const rawTasks = await prisma.gameTask.findMany({
    where: { batchId, status: status as never },
    orderBy: [{ batch: { createdAt: "desc" } }, { gameNumber: "asc" }],
    include: { batch: { select: { code: true } } },
  });
  const tasks = await Promise.all(
    rawTasks.map(async (task, index) => (index < 60 ? { ...task, ...(await summarizeTaskVisuals(config.productionRoot, task)) } : task)),
  );
  res.json({ tasks });
});

app.get("/api/tasks/:id", async (req, res) => {
  const task = await prisma.gameTask.findUnique({
    where: { id: req.params.id },
    include: { batch: { select: { code: true, status: true } }, logs: { orderBy: { createdAt: "desc" }, take: 100 } },
  });
  if (!task) return res.status(404).json({ error: "Task not found" });
  const [assets, visuals] = await Promise.all([
    prisma.assetGeneration.findMany({ where: { taskId: task.id }, orderBy: { createdAt: "desc" } }),
    summarizeTaskVisuals(config.productionRoot, task),
  ]);
  res.json({ task: { ...task, ...visuals }, logs: task.logs, assets });
});

app.get("/api/tasks/:id/workspace", async (req, res) => {
  const task = await prisma.gameTask.findUnique({ where: { id: req.params.id }, include: { batch: { select: { code: true } } } });
  if (!task) return res.status(404).json({ error: "Task not found" });
  const assets = await prisma.assetGeneration.findMany({ where: { taskId: task.id }, orderBy: { createdAt: "desc" } });
  const snapshot = await inspectTaskWorkspace(config.productionRoot, task, assets);
  res.json(snapshot);
});

app.get("/api/tasks/:id/export", async (req, res) => {
  const task = await prisma.gameTask.findUnique({ where: { id: req.params.id }, include: { batch: { select: { code: true } } } });
  if (!task) return res.status(404).json({ error: "Task not found" });
  const found = await locateTaskWorkspace(config.productionRoot, task);
  if (!found) return res.status(404).json({ error: "该任务尚未生成游戏目录。" });
  const folderName =
    found.gameSlug && /^[A-Za-z0-9-]+$/.test(found.gameSlug)
      ? found.gameSlug
      : `Game-${String(task.gameNumber).padStart(3, "0")}`;
  const entries = await collectCleanGameFiles(found.packageRoot, folderName);
  if (!entries.some((e) => e.zipPath === `${folderName}/index.html`)) {
    return res.status(409).json({ error: "当前游戏包尚未生成可运行的 index.html，暂不可导出。" });
  }
  const zipBuf = createZipBuffer(entries);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${folderName}.zip"`);
  res.send(zipBuf);
});

app.get("/api/batches/:id/export", async (req, res) => {
  const includePlayable = req.query.includePlayable === "1" || req.query.includePlayable === "true";
  const batch = await prisma.batch.findFirst({
    where: { OR: [{ id: req.params.id }, { code: req.params.id }] },
    include: { tasks: { orderBy: { gameNumber: "asc" } } },
  });
  if (!batch) return res.status(404).json({ error: "Batch not found" });

  const candidateTasks = includePlayable ? batch.tasks : batch.tasks.filter((t) => t.status === "PASSED");
  if (!candidateTasks.length) {
    return res.status(409).json({
      error: includePlayable ? "该批次暂无包含 index.html 的可玩游戏。" : "该批次暂无审核通过（PASSED）的游戏可导出。",
    });
  }

  const allEntries: ZipInputEntry[] = [];
  const indexRows = [["game_number", "folder_name", "idea_id", "status", "idea_description"]];
  let exportedGames = 0;

  for (const task of candidateTasks) {
    const found = await locateTaskWorkspace(config.productionRoot, { ...task, batch: { code: batch.code } });
    if (!found) continue;
    const slug =
      found.gameSlug && /^[A-Za-z0-9-]+$/.test(found.gameSlug)
        ? found.gameSlug
        : `Game-${String(task.gameNumber).padStart(3, "0")}`;
    const gameFiles = await collectCleanGameFiles(found.packageRoot, slug);
    if (!gameFiles.some((f) => f.zipPath === `${slug}/index.html`)) continue;
    allEntries.push(...gameFiles);
    indexRows.push([String(task.gameNumber), slug, task.ideaId, task.status, task.ideaDescription]);
    exportedGames += 1;
  }

  if (exportedGames === 0) {
    return res.status(409).json({ error: "未找到可打包的完整游戏目录。" });
  }

  const csvContent =
    indexRows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\r\n") + "\r\n";
  allEntries.push({ zipPath: "games-index.csv", data: Buffer.from(csvContent, "utf8") });

  const zipBuf = createZipBuffer(allEntries);
  const fileName = `${batch.code}-${exportedGames}games.zip`;
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.send(zipBuf);
});

app.use("/api/tasks/:id/preview", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).json({ error: "Method not allowed" });
  const rawSubPath = req.path.replace(/^\/+/, "");
  if (!rawSubPath && !req.originalUrl.split("?")[0]!.endsWith("/")) {
    return res.redirect(302, `/api/tasks/${encodeURIComponent(req.params.id)}/preview/index.html`);
  }
  let decodedSubPath = rawSubPath;
  try {
    decodedSubPath = decodeURIComponent(rawSubPath);
  } catch {
    return res.status(400).json({ error: "Invalid preview path encoding" });
  }
  const task = await prisma.gameTask.findUnique({ where: { id: req.params.id }, include: { batch: { select: { code: true } } } });
  if (!task) return res.status(404).json({ error: "Task not found" });
  try {
    const resolved = await resolveTaskPreviewFile(config.productionRoot, task, decodedSubPath || "index.html");
    if (!resolved) return res.status(404).json({ error: "Preview file not found" });
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(resolved.sendPath, { root: resolved.rootDir, dotfiles: "deny" }, (sendErr) => {
      if (sendErr && !res.headersSent) res.status(404).json({ error: "Preview file not found" });
    });
  } catch (error) {
    if (error instanceof InvalidBatchPathError) return res.status(400).json({ error: error.message });
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return res.status(404).json({ error: "Preview file not found" });
    throw error;
  }
});

app.post("/api/tasks/:id/retry", async (req, res) => {
  try {
    const mode = req.body?.mode as RerunMode | undefined;
    res.json({ task: await (mode ? rerunTask(req.params.id, mode) : retryTask(req.params.id)), message: "任务已加入执行队列" });
  } catch (error) {
    res.status(400).json({ error: messageOf(error) });
  }
});

app.post("/api/tasks/:id/rerun", async (req, res) => {
  try {
    const rawMode = String(req.body?.mode || "");
    const mode: RerunMode | undefined =
      rawMode === "full" || rawMode === "develop_only" || rawMode === "critic_only" || rawMode === "audit_only" ? rawMode : undefined;
    res.json({ task: await rerunTask(req.params.id, mode), message: "任务已按指定阶段重新入队" });
  } catch (error) {
    res.status(400).json({ error: messageOf(error) });
  }
});

app.post("/api/tasks/:id/cancel", async (req, res) => {
  try {
    res.json({ task: await cancelTask(req.params.id), message: "任务已取消" });
  } catch (error) {
    res.status(400).json({ error: messageOf(error) });
  }
});

app.get("/api/workers", async (_req, res) => {
  const settings = await getSettings();
  const workers = await prisma.worker.findMany({ where: { number: { lte: settings.maxConcurrency } }, orderBy: { number: "asc" } });
  res.json({ workers: await resolveWorkers(workers) });
});

app.get("/api/logs", async (req, res) => {
  const where = {
    ...(typeof req.query.batchId === "string" ? { batchId: req.query.batchId } : {}),
    ...(typeof req.query.taskId === "string" ? { taskId: req.query.taskId } : {}),
    ...(typeof req.query.workerNumber === "string" && Number.isFinite(Number(req.query.workerNumber))
      ? { workerNumber: Number(req.query.workerNumber) }
      : {}),
    ...(typeof req.query.stage === "string" ? { stage: req.query.stage } : {}),
  };
  const logs = await prisma.activityLog.findMany({
    where,
    take: 500,
    orderBy: { createdAt: "desc" },
    include: { batch: { select: { code: true } }, task: { select: { gameNumber: true, gameSlug: true } } },
  });
  res.json({ logs });
});

app.get("/api/agent/catalogs", async (_req, res) => res.json(await getAgentCatalogs()));

app.get("/api/models-3d", async (_req, res) => {
  try {
    res.json(await scan3dModelLibrary());
  } catch (error) {
    res.status(500).json({ error: messageOf(error) });
  }
});

app.post("/api/models-3d/rescan", async (_req, res) => {
  try {
    const catalog = await scan3dModelLibrary();
    res.json({ ...catalog, message: `已扫描并索引 ${catalog.total} 个 3D 模型资产` });
  } catch (error) {
    res.status(500).json({ error: messageOf(error) });
  }
});

app.post("/api/assets/test-provider", async (req, res) => {
  try {
    const savedRows = await prisma.setting.findMany({
      where: { key: { in: ["image2BaseUrl", "image2Model", "image2ApiKey"] } },
    });
    const saved = Object.fromEntries(savedRows.map((r) => [r.key, r.value]));
    const baseUrl = String(req.body?.image2BaseUrl || saved.image2BaseUrl || "https://api.openai.com/v1").trim();
    const model = String(req.body?.image2Model || saved.image2Model || "gpt-image-1").trim();
    const apiKey = String(req.body?.image2ApiKey || saved.image2ApiKey || "").trim();
    if (!apiKey) return res.status(400).json({ error: "请先输入或保存兼容生图 API Key 后再执行测试。" });
    const check = await dispatchHostMedia({ kind: "image-test", baseUrl, apiKey, model });
    res.json(check);
  } catch (error) {
    res.status(400).json({ error: messageOf(error) });
  }
});

app.get("/api/tasks/:id/session", async (req, res) => {
  try {
    res.json(await getTaskSession(req.params.id, Math.max(0, Number(req.query.after) || 0)));
  } catch (error) {
    res.status(404).json({ error: messageOf(error) });
  }
});

app.post("/api/tasks/:id/session/messages", async (req, res) => {
  try {
    res.status(202).json({ turn: await queueSessionMessage(req.params.id, req.body || {}) });
  } catch (error) {
    res.status(409).json({ error: messageOf(error) });
  }
});

app.post("/api/tasks/:id/session/interrupt", async (req, res) => {
  try {
    res.json(await interruptSessionTurn(req.params.id));
  } catch (error) {
    res.status(409).json({ error: messageOf(error) });
  }
});

app.get("/api/settings", async (_req, res) => res.json({ settings: await getSettings() }));

app.post("/api/cli/install/:provider", async (req, res) => {
  try {
    const status = await queueCliInstall(req.params.provider);
    res.status(202).json({ installId: status.installId, status: status.status });
  } catch (error) {
    res.status(409).json({ error: messageOf(error) });
  }
});

app.get("/api/cli/install/:installId", async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.installId)) return res.status(404).json({ error: "CLI installation was not found." });
  const status = await getCliInstall(req.params.installId);
  if (!status) return res.status(404).json({ error: "CLI installation was not found." });
  res.json(status);
});

app.patch("/api/settings", async (req, res) => {
  try {
    res.json({ settings: await updateSettings(req.body ?? {}), message: "设置已保存" });
  } catch (error) {
    res.status(400).json({ error: messageOf(error) });
  }
});

app.get("/api/assets", async (req, res) => {
  const taskId = typeof req.query.taskId === "string" ? req.query.taskId : undefined;
  res.json({ assets: await prisma.assetGeneration.findMany({ where: { taskId }, orderBy: { createdAt: "desc" }, take: 200 }) });
});

app.post("/api/assets/:id/regenerate", async (req, res) => {
  try {
    res.status(202).json({ task: await queueAssetRegeneration(req.params.id), message: "已加入单图重生成队列" });
  } catch (error) {
    res.status(409).json({ error: messageOf(error) });
  }
});

app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  send({ type: "connected" });
  liveEvents.on("update", send);
  const keepAlive = setInterval(() => res.write(": keep-alive\n\n"), 20_000);
  req.on("close", () => {
    clearInterval(keepAlive);
    liveEvents.off("update", send);
  });
});

app.get("/api/batches/:id/files", async (req, res) => {
  const batch = await prisma.batch.findFirst({ where: { OR: [{ id: req.params.id }, { code: req.params.id }] } });
  if (!batch) return res.status(404).json({ error: "Batch not found" });
  const directory = path.join(config.productionRoot, batch.code);
  const dirExists = await stat(directory).then((s) => s.isDirectory(), () => false);
  if (!dirExists) {
    return res.redirect(302, `/api/batches/${encodeURIComponent(batch.id)}/export`);
  }
  const requestedPath = typeof req.query.path === "string" ? req.query.path : "";
  let resolved: Awaited<ReturnType<typeof resolveBatchPath>>;
  try {
    resolved = await resolveBatchPath(directory, requestedPath);
  } catch (error) {
    if (error instanceof InvalidBatchPathError) return res.status(400).json({ error: error.message });
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return res.status(404).json({ error: "Batch path not found" });
    throw error;
  }
  const targetInfo = await stat(resolved.target);
  if (targetInfo.isFile()) return res.download(resolved.target, path.basename(resolved.target));
  if (!targetInfo.isDirectory()) return res.status(404).json({ error: "Batch path not found" });
  const entries = await listBatchEntries(resolved.target);
  const prefix = resolved.relativePath ? `${resolved.relativePath}/` : "";
  const links = entries
    .map((item) => {
      const relative = `${prefix}${item.path}`;
      return `<li><a href="?path=${encodeURIComponent(relative)}">${escapeHtml(item.path)}</a><span>${item.kind}</span></li>`;
    })
    .join("");
  const parentPath = path.posix.dirname(resolved.relativePath);
  const parent = resolved.relativePath
    ? `<li><a href="?path=${encodeURIComponent(parentPath === "." ? "" : parentPath)}">..</a><span>返回上级</span></li>`
    : "";
  res
    .type("html")
    .send(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(batch.code)} 成果目录</title><body><main><h1>${escapeHtml(batch.code)}</h1><ul>${parent}${links}</ul></main><style>body{font:15px system-ui,sans-serif;margin:0;background:#f4f6f7;color:#172528}main{max-width:960px;margin:48px auto;padding:0 20px}h1{font-size:24px}ul{list-style:none;padding:0;border-top:1px solid #ccd5d6}li{display:flex;justify-content:space-between;gap:20px;padding:12px 4px;border-bottom:1px solid #ccd5d6}a{color:#126b65;text-decoration:none;overflow-wrap:anywhere}span{color:#697879}</style></body></html>`,
    );
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(error);
  res.status(500).json({ error: messageOf(error) });
});

const server = app.listen(config.port, () => console.info(`H5 Game Factory API listening on ${config.port}`));

function countStatuses(statuses: string[]) {
  return statuses.reduce<Record<string, number>>((counts, status) => {
    counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  }, {});
}

async function resolveWorkers(
  workers: Array<{ number: number; status: string; currentTaskId: string | null; currentStage: string | null; startedAt: Date | null }>,
) {
  return Promise.all(
    workers.map(async (worker) => {
      const currentTask = worker.currentTaskId
        ? await prisma.gameTask.findUnique({
            where: { id: worker.currentTaskId },
            select: {
              id: true,
              gameNumber: true,
              gameSlug: true,
              ideaId: true,
              ideaDescription: true,
              sessionId: true,
              batch: { select: { code: true } },
            },
          })
        : null;
      const recentLogs = await prisma.activityLog.findMany({
        where: { workerNumber: worker.number },
        take: 5,
        orderBy: { createdAt: "desc" },
        select: { id: true, stage: true, message: true, level: true, createdAt: true },
      });
      return {
        ...worker,
        name: `Worker ${worker.number}`,
        workerNumber: worker.number,
        currentTask,
        currentStage: worker.currentStage,
        sessionStatus: currentTask?.sessionId ? "已关联" : currentTask ? "建立中" : "空闲",
        runtimeSeconds: worker.startedAt ? Math.floor((Date.now() - worker.startedAt.getTime()) / 1000) : 0,
        recentLogs,
        lastLog: recentLogs[0]?.message,
      };
    }),
  );
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function listBatchEntries(root: string): Promise<Array<{ path: string; kind: string }>> {
  const output: Array<{ path: string; kind: string }> = [];
  const pending = [{ absolute: root, relative: "" }];
  while (pending.length) {
    const current = pending.pop()!;
    const entries = await readdir(current.absolute, { withFileTypes: true });
    for (const entry of entries) {
      const relative = path.posix.join(current.relative, entry.name);
      if (entry.isDirectory()) {
        output.push({ path: relative, kind: "文件夹" });
        pending.push({ absolute: path.join(current.absolute, entry.name), relative });
      } else if (entry.isFile()) {
        output.push({ path: relative, kind: "文件" });
      }
    }
  }
  return output.sort((a, b) => a.path.localeCompare(b.path));
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

async function shutdown() {
  server.close();
  await dashboardSubscriber.quit();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
