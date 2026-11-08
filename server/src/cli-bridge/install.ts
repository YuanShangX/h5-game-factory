import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { config } from "../config.js";
import { bridgeRedis } from "./connection.js";
import { getBridgeStatus } from "./client.js";
import { INSTALL_LOCK_PREFIX, INSTALL_QUEUE, installStateKey, type CliInstallJob } from "./types.js";

export const installableProviders = ["codex-cli", "claude-code", "pi-cli"] as const;
export type InstallableProvider = typeof installableProviders[number];

export type CliInstallStatus = {
  installId: string;
  provider: InstallableProvider;
  status: "queued" | "running" | "completed" | "failed";
  logs: string[];
  error?: string;
  version?: string;
  createdAt: string;
  updatedAt: string;
};

function isProvider(value: string): value is InstallableProvider {
  return (installableProviders as readonly string[]).includes(value);
}

function parseState(raw: Record<string, string>): CliInstallStatus | undefined {
  if (!raw.installId || !isProvider(raw.provider) || !["queued", "running", "completed", "failed"].includes(raw.status)) return undefined;
  let logs: string[] = [];
  try { logs = JSON.parse(raw.logs || "[]"); } catch { /* Invalid persisted logs are omitted. */ }
  return { installId: raw.installId, provider: raw.provider, status: raw.status as CliInstallStatus["status"], logs, ...(raw.error ? { error: raw.error } : {}), ...(raw.version ? { version: raw.version } : {}), createdAt: raw.createdAt || "", updatedAt: raw.updatedAt || "" };
}

export async function getCliInstall(installId: string, redisUrl = config.redisUrl) {
  const redis = bridgeRedis(redisUrl);
  try { return parseState(await redis.hgetall(installStateKey(installId))); }
  finally { redis.disconnect(); }
}

export async function queueCliInstall(providerName: string, redisUrl = config.redisUrl) {
  if (!isProvider(providerName)) throw new Error("不支持安装该 CLI 提供商。");
  const bridge = await getBridgeStatus(undefined, redisUrl);
  if (!bridge.available) throw new Error(bridge.reason || "请先启动本机 SDK Runner。");
  const provider = bridge.host?.providers.find((item) => item.id === providerName);
  if (provider?.cliInstalled) throw new Error(`${provider.label || providerName} CLI 已安装，无需重复安装。`);

  const redis = bridgeRedis(redisUrl);
  const queue = new Queue<CliInstallJob>(INSTALL_QUEUE, { connection: redis });
  const lockKey = `${INSTALL_LOCK_PREFIX}${providerName}`;
  const installId = randomUUID();
  const now = new Date().toISOString();
  try {
    const locked = await redis.set(lockKey, installId, "EX", 1800, "NX");
    if (!locked) {
      const existingId = await redis.get(lockKey);
      const existing = existingId ? await getCliInstall(existingId, redisUrl) : undefined;
      if (existing && ["queued", "running"].includes(existing.status)) return existing;
      throw new Error("该 CLI 的安装任务正在启动，请稍后重试。");
    }
    const state: CliInstallStatus = { installId, provider: providerName, status: "queued", logs: ["安装任务已排队；只会在本机 Runner 上执行。"], createdAt: now, updatedAt: now };
    const stateKey = installStateKey(installId);
    await redis.hset(stateKey, { ...state, logs: JSON.stringify(state.logs) });
    await redis.expire(stateKey, 7 * 86400);
    await queue.add("install", { installId, provider: providerName }, { jobId: `install-${installId}`, attempts: 1, removeOnComplete: { age: 86400, count: 100 }, removeOnFail: { age: 604800, count: 100 } });
    return state;
  } catch (error) {
    if (await redis.get(lockKey) === installId) await redis.del(lockKey);
    throw error;
  } finally {
    await queue.close();
    redis.disconnect();
  }
}
