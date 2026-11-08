import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { terminateProcessTree } from "../cli/runner.js";
import { startOwnerWatchdog } from "../cli-bridge/watchdog.js";
import type { CliEvent, CliResult } from "../cli/types.js";
import type { SdkExecuteOptions, SdkProviderStatus } from "./types.js";

const running = new Map<string, { sessionId?: string; abort: () => void }>();
export function terminateSdkTask(id: string) { running.get(id)?.abort(); }
export function terminateSdkSession(id: string) { for (const run of running.values()) if (run.sessionId === id) run.abort(); }
export function isSdkSessionRunning(id: string) { return [...running.values()].some((run) => run.sessionId === id); }
type RunOptions = Omit<SdkExecuteOptions, "signal"> & { timeoutMs: number; signal?: AbortSignal };

/** Child hosts official SDK code; it never constructs agent CLI execution flags. */
async function invoke<T>(provider: string, operation: "probe" | "execute", options: Partial<RunOptions>): Promise<T> {
  if (options.signal?.aborted) throw new Error("SDK execution cancelled before start");
  const env = { ...(options.env || process.env) };
  const secrets = Object.entries(env).filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key) && value && value.length > 7).map(([, value]) => value!);
  const redact = (value: string) => secrets.reduce((text, secret) => text.split(secret).join("[REDACTED]"), value);
  const key = options.taskId || `probe-${randomUUID()}`;
  const runId = randomUUID();
  if (running.has(key)) throw new Error("SDK task is already running");
  const { onEvent, onSessionId, env: _env, signal: _signal, ...wireOptions } = options;
  return new Promise<T>((resolve, reject) => {
    const child = fork(fileURLToPath(new URL("./worker.js", import.meta.url)), [], {
      cwd: options.workspace, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: [],
    });
    if (child.pid) startOwnerWatchdog(child.pid, (options.timeoutMs || 25_000) + 30_000);
    let done = false, resultReceived = false, failure = "", stderr = "";
    let sequence = Promise.resolve();
    const finish = (error?: Error, value?: T) => {
      if (done) return;
      done = true; clearTimeout(timer); options.signal?.removeEventListener("abort", externalAbort); running.delete(key); terminateProcessTree(child);
      error ? reject(error) : resolve(value!);
    };
    const abort = (reason = "SDK execution cancelled") => {
      failure ||= reason;
      if (child.connected) child.send({ kind: "abort" });
      // Give the official SDK a short opportunity to persist its interrupted session.
      setTimeout(() => finish(new Error(failure)), 2500).unref();
    };
    const externalAbort = () => abort("SDK execution cancelled");
    options.signal?.addEventListener("abort", externalAbort, { once: true });
    const active = { sessionId: options.sessionId, abort: () => abort() };
    running.set(key, active);
    const timer = setTimeout(() => abort("SDK execution timed out"), options.timeoutMs || 25_000);
    const enqueue = (fn: () => void | Promise<void>) => {
      sequence = sequence.then(fn).catch((error) => finish(new Error(redact(String(error)))));
    };
    child.stdout?.on("data", () => { /* SDK logging is not a conversation event. */ });
    child.stderr?.on("data", (chunk) => { stderr = redact(stderr + chunk.toString()).slice(-4000); });
    child.on("message", (message: any) => {
      if (done) return;
      if (message.kind === "session") enqueue(async () => {
        if (active.sessionId && active.sessionId !== message.id) throw new Error("SDK session changed unexpectedly");
        active.sessionId = message.id; await onSessionId?.(message.id);
      });
      if (message.kind === "event") enqueue(async () => {
        const event: CliEvent = { ...message.event, turnId: runId, itemId: message.event.itemId ? `${runId}:${message.event.itemId}` : undefined, text: redact(String(message.event.text || "")).slice(-80_000) };
        await onEvent?.(event);
      });
      if (message.kind === "error") enqueue(() => finish(new Error(failure || redact(message.error))));
      if (message.kind === "result") {
        resultReceived = true;
        enqueue(() => finish(failure ? new Error(failure) : undefined, JSON.parse(redact(JSON.stringify(message.value)))));
      }
    });
    child.on("error", (error) => finish(error));
    child.on("exit", (code) => { if (!done && !resultReceived) finish(new Error(failure || `SDK process exited ${code}: ${stderr}`)); });
    child.send({ kind: "start", provider, operation, options: wireOptions });
  });
}
export function probeSdk(provider: string, executablePath?: string, env?: NodeJS.ProcessEnv) {
  return invoke<SdkProviderStatus>(provider, "probe", { executablePath, env, timeoutMs: 30_000 });
}
export function runSdk(provider: string, options: RunOptions) { return invoke<CliResult>(provider, "execute", options); }
