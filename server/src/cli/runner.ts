import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { CliEvent, CliResult, CliRunOptions } from "./types.js";

type ActiveRun = { child: ChildProcess; stop: (reason: string) => void };
const active = new Map<string, ActiveRun>();
const OUTPUT_LIMIT = 30_000;
const EVENT_LIMIT = 300;
const LINE_LIMIT = 1_048_576;

export function terminateProcessTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, shell: false, stdio: "ignore" });
    killer.on("error", () => child.kill());
    killer.on("close", (code) => { if (code) child.kill(); });
  } else {
    // Each execution has its own process group, so npm/build subprocesses are stopped too.
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  }
}
export function terminateCliTask(taskId: string) { active.get(`task:${taskId}`)?.stop("CLI execution cancelled"); }
export function terminateCliSession(sessionId: string) { active.get(`session:${sessionId}`)?.stop("CLI execution cancelled"); }
export function isCliSessionRunning(sessionId: string) { return active.has(`session:${sessionId}`); }

export async function runCli(options: CliRunOptions): Promise<CliResult> {
  if (active.has(`task:${options.taskId}`)) throw new Error(`CLI task is already running: ${options.taskId}`);
  if (options.sessionId && active.has(`session:${options.sessionId}`)) throw new Error("CLI session is already running");
  if (options.sessionId && !options.adapter.capabilities.resume) throw new Error("Selected CLI does not support session recovery");
  if (options.model && !options.adapter.capabilities.model) throw new Error("Selected CLI does not support model overrides");
  if (options.reasoningEffort && !options.adapter.capabilities.reasoningEffort) throw new Error("Selected CLI does not support reasoning effort overrides");
  if (options.sandbox && !options.adapter.capabilities.workspaceSandbox) throw new Error("Selected CLI does not support the requested sandbox");
  const args = options.adapter.buildArgs(options);
  const env = { ...(options.env ?? process.env) };
  const secrets = Object.entries(env).filter(([key, value]) => /(?:KEY|TOKEN|SECRET|PASSWORD)/i.test(key) && value && value.length >= 8).map(([, value]) => value!);
  const redact = (text: string) => secrets.reduce((value, secret) => value.split(secret).join("[REDACTED]"), text);
  return new Promise<CliResult>((resolve, reject) => {
    const child = spawn(options.command.command, [...options.command.prefixArgs, ...args], {
      cwd: options.workspace, env, windowsHide: true, shell: false,
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"],
    });
    let failure: string | undefined;
    let sessionId = options.sessionId || "";
    let completed = false;
    let output = "";
    let usage: CliResult["usage"];
    const events: CliEvent[] = [];
    let callbacks: Promise<void> = Promise.resolve();
    let pendingCallbacks = 0;
    let callbacksAborted = false;
    let releaseCallbacks!: () => void;
    const callbacksStopped = new Promise<void>((resolveStopped) => { releaseCallbacks = resolveStopped; });
    const execution: ActiveRun = { child, stop: (reason) => {
      failure ||= reason;
      callbacksAborted = true;
      releaseCallbacks();
      terminateProcessTree(child);
    } };
    active.set(`task:${options.taskId}`, execution);
    if (sessionId) active.set(`session:${sessionId}`, execution);
    const timeout = setTimeout(() => execution.stop(`CLI execution timed out after ${options.timeoutMs} ms`), options.timeoutMs);
    const enqueue = (callback: () => void | Promise<void>) => {
      pendingCallbacks++;
      if (pendingCallbacks >= 100) { child.stdout!.pause(); child.stderr!.pause(); }
      callbacks = callbacks.then(() => callbacksAborted ? undefined : callback()).catch((error) => execution.stop(`CLI event persistence failed: ${redact(String(error))}`)).finally(() => {
        pendingCallbacks--;
        if (pendingCallbacks < 50) { child.stdout!.resume(); child.stderr!.resume(); }
      });
    };
    const record = (type: CliEvent["type"], text: string) => {
      const safe = redact(text);
      output = (output + safe + "\n").slice(-OUTPUT_LIMIT);
      const event: CliEvent = { type, text: safe.slice(-8000), at: new Date().toISOString() };
      events.push(event);
      if (events.length > EVENT_LIMIT) events.shift();
      if (options.onEvent) enqueue(() => options.onEvent!(event));
    };
    const handleLine = (line: string, stream: "stdout" | "stderr") => {
      if (!line.trim()) return;
      record(stream, line);
      if (stream !== "stdout") return;
      let parsed;
      try { parsed = options.adapter.parseEvent(line); }
      catch (error) { execution.stop(`CLI protocol parser failed: ${redact(String(error))}`); return; }
      if (!parsed) return;
      if (parsed.error) failure ||= redact(parsed.error);
      if (parsed.completed) completed = true;
      if (parsed.usage) usage = parsed.usage;
      if (parsed.sessionId && parsed.sessionId !== sessionId) {
        if (sessionId) { execution.stop("CLI returned a different session than the requested game session"); return; }
        const owner = active.get(`session:${parsed.sessionId}`);
        if (owner && owner !== execution) { execution.stop("CLI returned a session owned by another running game"); return; }
        sessionId = parsed.sessionId;
        active.set(`session:${sessionId}`, execution);
        record("session", sessionId);
        if (options.onSessionId) enqueue(() => options.onSessionId!(sessionId));
      }
    };
    const attach = (stream: NodeJS.ReadableStream, type: "stdout" | "stderr") => {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      stream.on("data", (chunk: Buffer) => {
        pending += decoder.write(chunk);
        let newline: number;
        while ((newline = pending.indexOf("\n")) !== -1) {
          const line = pending.slice(0, newline).replace(/\r$/, "");
          pending = pending.slice(newline + 1);
          handleLine(line, type);
        }
        if (pending.length > LINE_LIMIT) { execution.stop("CLI emitted an oversized event"); pending = ""; }
      });
      stream.on("end", () => { pending += decoder.end(); if (pending) handleLine(pending, type); });
    };
    attach(child.stdout!, "stdout");
    attach(child.stderr!, "stderr");
    const cleanup = () => {
      for (const [key, value] of active) if (value === execution) active.delete(key);
    };
    child.on("error", (error) => { clearTimeout(timeout); cleanup(); reject(error); });
    child.stdin!.on("error", (error: NodeJS.ErrnoException) => { if (error.code !== "EPIPE") execution.stop(error.message); });
    child.on("close", (code) => {
      cleanup();
      // The task deadline also covers session/log persistence. A dead DB callback
      // must not leave a completed CLI occupying the workflow indefinitely.
      void Promise.race([callbacks, callbacksStopped]).then(() => {
        clearTimeout(timeout);
        if (!sessionId) failure ||= "CLI exited without a session identifier";
        if (!completed) failure ||= "CLI exited without a completed turn";
        if (code !== 0) failure ||= `CLI exited with code ${code ?? "unknown"}`;
        resolve({ sessionId, completed: completed && !failure, exitCode: failure ? code || 1 : 0, output, events, usage, error: failure });
      }, (error) => { clearTimeout(timeout); reject(error); });
    });
    try { if (child.pid) options.onSpawn?.(child.pid); }
    catch (error) { execution.stop(`CLI process supervision failed: ${String(error)}`); }
    child.stdin!.end(options.prompt);
  });
}
