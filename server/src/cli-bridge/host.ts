import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Job, Queue, Worker } from "bullmq";
import { cliInheritedEnvironment, config } from "../config.js";
import { getCliAdapter, runCli, terminateCliTask, type CliCommand } from "../cli/index.js";
import { bridgeRedis } from "./connection.js";
import { BRIDGE_CANCELLATIONS, BRIDGE_HEARTBEAT, BRIDGE_LEADER, BRIDGE_QUEUE, cancellationKey, eventStreamKey, type BridgeHeartbeat, type BridgeProviderStatus, type BridgeResult, type BridgeTask } from "./types.js";
import { resolveBridgeWorkspace, rewriteBridgePrompt, validateBridgeTask } from "./workspace.js";
import { startOwnerWatchdog } from "./watchdog.js";
import { providerDefinitions } from "../sdk/registry.js";
import { probeSdk, runSdk, terminateSdkTask } from "../sdk/runner.js";
import { installLocalCli, probeInstalledCli } from "./installer.js";
import { INSTALL_LOCK_PREFIX, INSTALL_QUEUE, installStateKey, type CliInstallJob } from "./types.js";
import { detectLocalBlender, startHostMediaWorker } from "../host-media.js";

const RELEASE = "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";
const RENEW = "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end";
export type BridgeHostOptions = {
  redisUrl?: string;
  productionRoot?: string;
  sourceRoot?: string;
  /** Dependency injection for executable protocol integration tests; not accepted from jobs. */
  providerCommands?: Record<string, CliCommand>;
};

export async function startBridgeHost(options: BridgeHostOptions = {}) {
  const redisUrl = options.redisUrl || process.env.CLI_BRIDGE_REDIS_URL || "redis://127.0.0.1:16379";
  const productionRoot = path.resolve(options.productionRoot || process.env.CLI_BRIDGE_PRODUCTION_ROOT || path.join(config.projectRoot, "batches"));
  const sourceRoot = path.resolve(options.sourceRoot || process.env.CLI_BRIDGE_SOURCE_ROOT || path.join(config.projectRoot, "source"));
  await mkdir(productionRoot, { recursive: true });
  await realpath(sourceRoot);
  const redis = bridgeRedis(redisUrl);
  const hostId = `host-${randomUUID()}`;
  const startedAt = new Date().toISOString();
  const savedConcurrency = Number(await redis.get("h5-game-production:worker-concurrency"));
  let concurrency = Math.max(1, Math.min(15, Number.isInteger(savedConcurrency) && savedConcurrency > 0 ? savedConcurrency : Number(process.env.WORKFLOW_MAX_CONCURRENCY || 3)));
  const commands = new Map<string, CliCommand>();
  const providers: BridgeProviderStatus[] = [];
  if (options.providerCommands) {
    // Fixture injection is only available to tests in this process, never to queue jobs.
    for (const [id, command] of Object.entries(options.providerCommands)) {
      const adapter = getCliAdapter(id);
      commands.set(id, command);
      providers.push({ id, label: adapter.label, sdkPackage: "test-fixture", available: true, executable: command.source, version: "test fixture", models: [{ id: "fixture-model", label: "Fixture model", reasoningEfforts: [] }], capabilities: adapter.capabilities, reasoningEfforts: [] });
    }
  } else {
    for (const definition of providerDefinitions) {
      const configuredPath = definition.id === "codex-cli" ? cliInheritedEnvironment.CLI_BRIDGE_CODEX_PATH || cliInheritedEnvironment.CODEX_CLI_PATH
        : definition.id === "claude-code" ? cliInheritedEnvironment.CLAUDE_CODE_CLI_PATH : undefined;
      try {
        const status = await probeSdk(definition.id, configuredPath, cliInheritedEnvironment);
        const cli = await probeInstalledCli(definition.id as "codex-cli" | "claude-code" | "pi-cli", cliInheritedEnvironment, configuredPath).catch(() => undefined);
        providers.push({ ...status, cliInstalled: Boolean(cli), cliVersion: cli?.version, cliExecutable: cli?.executable.source, reasoningEfforts: [] });
      } catch (error) {
        const configuredPath = definition.id === "codex-cli" ? cliInheritedEnvironment.CLI_BRIDGE_CODEX_PATH || cliInheritedEnvironment.CODEX_CLI_PATH
          : definition.id === "claude-code" ? cliInheritedEnvironment.CLAUDE_CODE_CLI_PATH : undefined;
        const cli = await probeInstalledCli(definition.id as "codex-cli" | "claude-code" | "pi-cli", cliInheritedEnvironment, configuredPath).catch(() => undefined);
        providers.push({ ...definition, available: false, cliInstalled: Boolean(cli), cliVersion: cli?.version, cliExecutable: cli?.executable.source, reason: String(error), models: [], reasoningEfforts: [], capabilities: { resume: true, model: true, reasoningEffort: true, workspaceSandbox: false } });
      }
    }
  }
  if (!await redis.set(BRIDGE_LEADER, hostId, "PX", 20_000, "NX")) { redis.disconnect(); throw new Error("另一台本机 SDK Runner 已连接；先停止原进程。"); }
  const terminate = (taskId: string) => { terminateSdkTask(taskId); terminateCliTask(taskId); };
  const queue = new Queue<BridgeTask, BridgeResult>(BRIDGE_QUEUE, { connection: redis });
  await queue.setGlobalConcurrency(concurrency);
  const workerRedis = bridgeRedis(redisUrl, true);
  const installWorkerRedis = bridgeRedis(redisUrl, true);
  const subscriber = bridgeRedis(redisUrl);
  const active = new Map<string, string>();
  const assetsLibraryRoot = path.resolve(config.assetsLibraryRoot || path.join(config.projectRoot, "assets-library"));
  const blenderStatus = options.providerCommands ? { available: false, reason: "fixture mode" } : await detectLocalBlender(undefined, cliInheritedEnvironment);
  const mediaWorker = options.providerCommands ? null : startHostMediaWorker(redisUrl, productionRoot, cliInheritedEnvironment);
  let shuttingDown = false;
  let unhealthy = false;
  const writeHeartbeat = async () => {
    if (shuttingDown || unhealthy) return;
    const owned = await redis.eval(RENEW, 1, BRIDGE_LEADER, hostId, "20000");
    if (!owned) throw new Error("CLI Bridge leadership expired; stopping local executions");
    const heartbeat: BridgeHeartbeat = { hostId, pid: process.pid, startedAt, heartbeatAt: new Date().toISOString(), productionRoot, sourceRoot, concurrency, providers, blender: blenderStatus, runningTaskIds: [...active.keys()] };
    await redis.set(BRIDGE_HEARTBEAT, JSON.stringify(heartbeat), "EX", 15);
  };
  await writeHeartbeat();

  const execute = async (job: Job<BridgeTask, BridgeResult>) => {
    const task = job.data;
    validateBridgeTask(task);
    if (unhealthy || await redis.get(BRIDGE_LEADER) !== hostId) throw new Error("Local CLI Bridge no longer owns the host lease");
    const provider = providers.find((item) => item.id === task.provider);
    if (!provider?.available) throw new Error(`本机 SDK 不可用：${task.provider}: ${provider?.reason || "unknown"}`);
    const command = commands.get(task.provider);
    if (!command && task.model) {
      const model = provider.models?.find((item) => item.id === task.model);
      if (!model) throw new Error("所选模型不在该 SDK 当前目录中，请刷新 Runner 的模型目录。");
      if (task.reasoningEffort && !model.reasoningEfforts.some((item) => item.id === task.reasoningEffort)) throw new Error("该模型不支持所选推理强度。");
    }
    if (!command && task.reasoningEffort && !task.model) throw new Error("指定推理强度前请先选择该 SDK 的具体模型。");
    if (await redis.exists(cancellationKey(job.id!))) throw new Error("CLI execution cancelled before start");
    const workspace = await resolveBridgeWorkspace(productionRoot, task.workspaceRelative);
    const bindingKey = `h5-cli-bridge:workspace-binding:${task.taskId}`;
    await redis.set(bindingKey, workspace, "NX");
    if (await redis.get(bindingKey) !== workspace) throw new Error("Game task is bound to a different workspace");
    const bindSession = async (sessionId: string) => {
      const sessionKey = `h5-cli-bridge:session-binding:${task.provider}:${sessionId}`;
      await redis.set(sessionKey, task.taskId, "NX");
      if (await redis.get(sessionKey) !== task.taskId) throw new Error("CLI session belongs to another game");
    };
    if (task.sessionId) await bindSession(task.sessionId);
    const lockScope = task.operation === "assets" ? "assets" : "main";
    const taskLock = `h5-cli-bridge:task-lock:${task.taskId}`;
    const workspaceLock = `h5-cli-bridge:workspace-lock:${createHash("sha256").update(`${workspace.toLowerCase()}:${lockScope}`).digest("hex")}`;
    const ttl = 20_000;
    if (!await redis.set(taskLock, job.id!, "PX", ttl, "NX")) throw new Error("此游戏已有本机 CLI 执行，禁止并发重复执行。");
    if (!await redis.set(workspaceLock, job.id!, "PX", ttl, "NX")) {
      await redis.eval(RELEASE, 1, taskLock, job.id!);
      throw new Error("此游戏工作目录已被另一 CLI 作业占用。");
    }
    active.set(task.taskId, job.id!);
    const reports = path.join(workspace, "reports", "sessions");
    try {
      await mkdir(reports, { recursive: true });
      const reportRelative = path.relative(workspace, await realpath(reports));
      if (reportRelative.startsWith("..") || path.isAbsolute(reportRelative)) throw new Error("Session reports escape the game workspace");
    } catch (error) {
      active.delete(task.taskId);
      await Promise.allSettled([redis.eval(RELEASE, 1, taskLock, job.id!), redis.eval(RELEASE, 1, workspaceLock, job.id!)]);
      throw error;
    }
    const eventFile = path.join(reports, `${job.id}.jsonl`);
    let monitorRunning = false;
    const monitor = setInterval(() => {
      if (monitorRunning) return;
      monitorRunning = true;
      void Promise.all([
        redis.exists(cancellationKey(job.id!)),
        redis.eval(RENEW, 1, taskLock, job.id!, String(ttl)),
        redis.eval(RENEW, 1, workspaceLock, job.id!, String(ttl)),
      ]).then(([cancelled, taskOwned, workspaceOwned]) => { if (cancelled || !taskOwned || !workspaceOwned) terminate(task.taskId); }, () => terminate(task.taskId)).finally(() => { monitorRunning = false; });
    }, 1000);
    try {
      let eventNumber = 0;
      const resolvedImages: string[] = [];
      if (task.imagePaths?.length) {
        for (const relImg of task.imagePaths) {
          const candidate = path.resolve(workspace, ...relImg.split(/[\\/]/));
          const relCheck = path.relative(workspace, candidate);
          if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) throw new Error("Bridge image escapes workspace");
          resolvedImages.push(candidate);
        }
      }
      const isolateMcpServers = task.isolateMcpServers ?? (Boolean(task.operation) && task.operation !== "chat");
      const executionOptions = {
        taskId: task.taskId, workspace,
        prompt: rewriteBridgePrompt(task.prompt, sourceRoot, productionRoot, assetsLibraryRoot),
        sessionId: task.sessionId, model: task.model, reasoningEffort: task.reasoningEffort,
        ...(isolateMcpServers ? { isolateMcpServers: true } : {}),
        ...(resolvedImages.length ? { imagePaths: resolvedImages } : {}),
        timeoutMs: task.timeoutMs, env: cliInheritedEnvironment,

        onSessionId: async (sessionId: string) => {
          await bindSession(sessionId);
          await job.updateProgress({ hostId, sessionId });
          await writeFile(path.join(reports, `${job.id}-session.json`), JSON.stringify({ provider: task.provider, sessionId, workspace, hostId, createdAt: new Date().toISOString() }, null, 2));
        },
        onEvent: async (rawEvent: import("../cli/types.js").CliEvent) => {
          const event = { ...rawEvent, itemId: rawEvent.itemId ? `${job.id}:${rawEvent.itemId}` : undefined, turnId: rawEvent.turnId || job.id, eventId: `${job.id}-${++eventNumber}` };
          await appendFile(eventFile, JSON.stringify(event) + "\n", "utf8");
          await redis.xadd(eventStreamKey(job.id!), "MAXLEN", "~", 1000, "*", "event", JSON.stringify(event));
          await redis.expire(eventStreamKey(job.id!), 86400);
        },
      };
      const result = command
        ? await runCli({ ...executionOptions, command, adapter: getCliAdapter(task.provider), onSpawn: (pid) => { startOwnerWatchdog(pid, task.timeoutMs + 120_000); } })
        : await runSdk(task.provider, { ...executionOptions, executablePath: provider.executable });
      await writeFile(path.join(reports, `${job.id}-result.json`), JSON.stringify(result, null, 2), "utf8");
      return result;
    } finally {
      clearInterval(monitor);
      active.delete(task.taskId);
      await Promise.allSettled([redis.eval(RELEASE, 1, taskLock, job.id!), redis.eval(RELEASE, 1, workspaceLock, job.id!)]);
    }
  };
  const worker = new Worker<BridgeTask, BridgeResult>(BRIDGE_QUEUE, execute, { connection: workerRedis, concurrency, maxStalledCount: 0, lockDuration: 30_000 });
  worker.on("error", (error) => console.error("CLI bridge worker error", error.message));
  const installWorker = new Worker<CliInstallJob>(INSTALL_QUEUE, async (job) => {
    const { installId, provider: providerId } = job.data;
    const provider = providers.find((item) => item.id === providerId);
    const lockKey = `${INSTALL_LOCK_PREFIX}${providerId}`;
    const stateKey = installStateKey(installId);
    const update = async (patch: Record<string, string>) => redis.hset(stateKey, { ...patch, updatedAt: new Date().toISOString() });
    const log = async (line: string) => {
      const existing = await redis.hget(stateKey, "logs");
      let logs: string[] = [];
      try { logs = JSON.parse(existing || "[]"); } catch { /* Ignore invalid old state. */ }
      logs.push(line.slice(0, 4000));
      await update({ logs: JSON.stringify(logs.slice(-200)) });
    };
    try {
      if (!provider) throw new Error(`Unknown local CLI provider: ${providerId}`);
      if (provider.cliInstalled) throw new Error(`${provider.label || providerId} CLI 已安装，无需重复安装。`);
      await update({ status: "running", error: "" });
      await log("本机 Runner 开始执行安装。");
      let installed = await installLocalCli(providerId, { env: cliInheritedEnvironment, onLog: log });
      const cliPath = providerId === "codex-cli" ? cliInheritedEnvironment.CLI_BRIDGE_CODEX_PATH || cliInheritedEnvironment.CODEX_CLI_PATH
        : providerId === "claude-code" ? cliInheritedEnvironment.CLAUDE_CODE_CLI_PATH : undefined;
      let cli: Awaited<ReturnType<typeof probeInstalledCli>>;
      try { cli = await probeInstalledCli(providerId, cliInheritedEnvironment, cliPath); }
      catch (error) {
        if (installed.method !== "official-script") throw error;
        await log(`官方脚本未能通过 CLI 版本检查（${error instanceof Error ? error.message : String(error)}）；改用官方 npm 安装。`);
        installed = await installLocalCli(providerId, { env: cliInheritedEnvironment, onLog: log, forceNpm: true });
        cli = await probeInstalledCli(providerId, cliInheritedEnvironment, cliPath);
      }
      const runtime = await probeSdk(providerId, cliPath, cliInheritedEnvironment).catch((error) => ({ available: false, models: [], reason: error instanceof Error ? error.message : String(error) }));
      Object.assign(provider, runtime, { cliInstalled: true, cliVersion: cli.version, cliExecutable: cli.executable.source, reasoningEfforts: [] });
      await writeHeartbeat();
      await update({ status: "completed", error: "", version: cli.version });
      await log(`CLI 已验证：${cli.version}（${installed.method}）。模型目录可刷新读取。`);
      return { version: cli.version, method: installed.method };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await update({ status: "failed", error: message });
      await log(`安装失败：${message}`);
      throw error;
    } finally {
      await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", 1, lockKey, installId).catch(() => undefined);
    }
  }, { connection: installWorkerRedis, concurrency: 1, maxStalledCount: 0, lockDuration: 10 * 60_000 });
  installWorker.on("error", (error) => console.error("CLI install worker error", error.message));
  await subscriber.subscribe(BRIDGE_CANCELLATIONS, "h5-game-production:settings");
  subscriber.on("message", (_channel, payload) => {
    try {
      if (_channel === "h5-game-production:settings") {
        const settings = JSON.parse(payload) as { concurrency?: number };
        if (Number.isInteger(settings.concurrency)) {
          concurrency = Math.max(1, Math.min(15, Number(settings.concurrency)));
          worker.concurrency = concurrency;
          void queue.setGlobalConcurrency(concurrency).catch((error) => console.error("CLI bridge concurrency update failed", error.message));
          void writeHeartbeat().catch((error) => console.error("CLI bridge heartbeat update failed", error.message));
        }
        return;
      }
      const message = JSON.parse(payload) as { taskId: string; jobId: string };
      if (active.get(message.taskId) === message.jobId) terminate(message.taskId);
    } catch { /* Invalid cancellation payloads have no effect. */ }
  });
  let renewing = false;
  const heartbeat = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void writeHeartbeat().catch((error) => {
      unhealthy = true;
      for (const taskId of active.keys()) terminate(taskId);
      void worker.pause(true).catch(() => undefined);
      console.error("CLI bridge heartbeat failed", error.message);
    }).finally(() => { renewing = false; });
  }, 5000);

  return {
    hostId, productionRoot, sourceRoot, providers, concurrency,
    async close() {
      shuttingDown = true;
      clearInterval(heartbeat);
      for (const taskId of active.keys()) terminate(taskId);
      await worker.close();
      await installWorker.close();
      if (mediaWorker) await mediaWorker.close();
      await queue.close();
      await subscriber.quit();
      await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then redis.call('del',KEYS[2]);return redis.call('del',KEYS[1]) else return 0 end", 2, BRIDGE_LEADER, BRIDGE_HEARTBEAT, hostId).catch(() => undefined);
      redis.disconnect();
      workerRedis.disconnect();
      installWorkerRedis.disconnect();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const host = await startBridgeHost();
  console.info(`Local CLI Bridge connected; max concurrency=${host.concurrency}; providers=${host.providers.filter((provider) => provider.available).map((provider) => provider.id).join(",") || "none"}`);
  let closing = false;
  const close = () => { if (!closing) { closing = true; void host.close().then(() => process.exit(0)); } };
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
}
