import { execFile, spawn } from "node:child_process";
import { access, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { Codex, type ThreadItem, type ThreadOptions } from "@openai/codex-sdk";
import { discoverCli } from "../cli/discovery.js";
import type { CliEvent, CliResult, CliUsage } from "../cli/types.js";
import type { AgentModel, SdkAdapter, SdkExecuteOptions, SdkProviderStatus } from "./types.js";

const execFileAsync = promisify(execFile);
const capabilities = { resume: true, model: true, reasoningEffort: true, workspaceSandbox: true };
const provider = { id: "codex-cli", label: "Codex", sdkPackage: "@openai/codex-sdk", capabilities };
const exists = (file: string) => access(file).then(() => true, () => false);
const targets: Record<string, [string, string]> = {
  "win32-x64": ["@openai/codex-win32-x64", "x86_64-pc-windows-msvc"],
  "win32-arm64": ["@openai/codex-win32-arm64", "aarch64-pc-windows-msvc"],
  "darwin-x64": ["@openai/codex-darwin-x64", "x86_64-apple-darwin"],
  "darwin-arm64": ["@openai/codex-darwin-arm64", "aarch64-apple-darwin"],
  "linux-x64": ["@openai/codex-linux-x64", "x86_64-unknown-linux-musl"],
  "linux-arm64": ["@openai/codex-linux-arm64", "aarch64-unknown-linux-musl"],
};

/** Use the user's installation; the SDK's own bundled CLI is never selected. */
export async function resolveCodexExecutable(executablePath?: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const resolved = await discoverCli({ executable: "codex" }, executablePath, env);
  if (!resolved.prefixArgs.length) return resolved.command;
  const entry = resolved.prefixArgs[0];
  const packageRoot = path.resolve(path.dirname(entry), "..");
  const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
  if (manifest.name !== "@openai/codex") throw new Error("Codex SDK requires the installed Codex native executable or its official npm launcher");
  const target = targets[`${process.platform}-${process.arch}`];
  if (!target) throw new Error(`Unsupported Codex platform: ${process.platform}-${process.arch}`);
  const roots = [path.join(packageRoot, "vendor")];
  try {
    roots.unshift(path.join(path.dirname(createRequire(entry).resolve(`${target[0]}/package.json`)), "vendor"));
  } catch { /* Older official npm installs place vendor beside bin. */ }
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  for (const root of roots) {
    for (const folder of ["bin", "codex"]) {
      const candidate = path.join(root, target[1], folder, name);
      if (await exists(candidate)) return realpath(candidate);
    }
  }
  throw new Error("The existing Codex installation has no native executable. Configure its executable path; the factory does not install another CLI.");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Codex model/list response");
  return value as Record<string, unknown>;
}

/** The catalog is supplied by this installed CLI, including each model's effort list. */
export function normalizeCodexModels(value: unknown): AgentModel[] {
  if (!Array.isArray(value)) throw new Error("Codex model/list did not return a model array");
  return value.map((item) => {
    const model = record(item);
    if (typeof model.model !== "string" || !model.model || typeof model.displayName !== "string" || !Array.isArray(model.supportedReasoningEfforts)) {
      throw new Error("Codex model/list returned an invalid model entry");
    }
    return {
      id: model.model,
      label: model.displayName,
      description: typeof model.description === "string" ? model.description : undefined,
      reasoningEfforts: model.supportedReasoningEfforts.map((entry) => {
        const effort = record(entry);
        if (typeof effort.reasoningEffort !== "string") throw new Error("Codex returned an invalid reasoning effort");
        return { id: effort.reasoningEffort, label: typeof effort.description === "string" ? `${effort.reasoningEffort} — ${effort.description}` : effort.reasoningEffort };
      }),
      defaultReasoningEffort: typeof model.defaultReasoningEffort === "string" ? model.defaultReasoningEffort : undefined,
      isDefault: model.isDefault === true,
    };
  });
}

/** Official app-server JSON-RPC is used only for discovery, never as an execution harness. */
export async function discoverCodexModels(executable: string, env?: NodeJS.ProcessEnv, timeoutMs = 15_000): Promise<AgentModel[]> {
  const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
    env, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  let nextId = 1;
  let stopped = false;
  let terminalError: Error | undefined;
  let receivedBytes = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const fail = (error: Error) => {
    terminalError = error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };
  child.stderr.resume(); // Do not surface local auth/config diagnostics in the catalog response.
  child.once("error", fail);
  child.stdin.on("error", fail);
  child.once("close", (code) => { if (!stopped) fail(new Error(`Codex model discovery exited before completion (${code})`)); });
  const timer = setTimeout(() => { fail(new Error("Codex model discovery timed out")); child.kill(); }, timeoutMs);
  child.stdout.on("data", (chunk: Buffer) => {
    receivedBytes += chunk.length;
    if (receivedBytes > 8_000_000) { fail(new Error("Codex model discovery exceeded its response limit")); child.kill(); }
  });
  lines.on("line", (line) => {
    try {
      const message = JSON.parse(line);
      if (typeof message.id !== "number") return;
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`Codex model/list: ${message.error.message || "request failed"}`));
      else waiter.resolve(message.result);
    } catch { fail(new Error("Codex model discovery returned invalid JSON")); }
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method: string, params: object): Promise<unknown> => {
    if (terminalError) return Promise.reject(terminalError);
    const id = nextId++;
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); send({ id, method, params }); });
  };
  try {
    await request("initialize", { clientInfo: { name: "h5_game_factory", title: "H5 Game Factory", version: "1.0.0" }, capabilities: null });
    send({ method: "initialized" });
    const models = new Map<string, AgentModel>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = record(await request("model/list", { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }));
      for (const model of normalizeCodexModels(page.data)) models.set(model.id, model);
      if (page.nextCursor !== null && page.nextCursor !== undefined && typeof page.nextCursor !== "string") throw new Error("Invalid Codex model cursor");
      cursor = (page.nextCursor as string | null | undefined) || undefined;
      if (cursor) {
        if (cursors.has(cursor)) throw new Error("Codex model discovery repeated a page cursor");
        cursors.add(cursor);
      }
    } while (cursor);
    return [...models.values()];
  } finally {
    stopped = true;
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

function itemEvent(item: ThreadItem, lifecycle: string): Omit<CliEvent, "at"> | undefined {
  const base = { itemId: item.id, status: "status" in item ? item.status : lifecycle.replace("item.", "") };
  switch (item.type) {
    case "agent_message": return { ...base, type: "message", role: "assistant", text: item.text };
    case "command_execution": return { ...base, type: "tool", toolName: "shell", text: `$ ${item.command}\n${item.aggregated_output}${item.exit_code === undefined ? "" : `\n[exit ${item.exit_code}]`}` };
    case "file_change": return { ...base, type: "tool", toolName: "file_change", text: item.changes.map((change) => `${change.kind}: ${change.path}`).join("\n") };
    case "mcp_tool_call": return {
      ...base, type: "tool", toolName: `${item.server}/${item.tool}`,
      text: [JSON.stringify(item.arguments), ...(item.result?.content || []).map((content) => content.type === "text" ? content.text : `[${content.type}]`), item.error?.message].filter(Boolean).join("\n"),
    };
    case "web_search": return { ...base, type: "tool", toolName: "web_search", text: item.query };
    case "todo_list": return { ...base, type: "status", text: item.items.map((todo) => `${todo.completed ? "[x]" : "[ ]"} ${todo.text}`).join("\n") };
    case "error": return { ...base, type: "error", text: item.message };
    // The GUI displays actions and messages; internal reasoning is not persisted.
    case "reasoning": return undefined;
  }
}

function redactor(env: NodeJS.ProcessEnv): (text: string) => string {
  const secrets = Object.entries(env).filter(([key, value]) => /(?:key|token|secret|password)/i.test(key) && value && value.length >= 6).map(([, value]) => value!);
  return (text) => {
    let result = text;
    for (const secret of secrets) result = result.split(secret).join("[REDACTED]");
    return result.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]");
  };
}

async function execute(options: SdkExecuteOptions): Promise<CliResult> {
  const events: CliEvent[] = [];
  const env = options.env || process.env;
  const redact = redactor(env);
  const runController = new AbortController();
  const abort = () => runController.abort(options.signal.reason);
  options.signal.addEventListener("abort", abort, { once: true });
  if (options.signal.aborted) abort();
  let sessionId = options.sessionId || "";
  let completed = false;
  let usage: CliUsage | undefined;
  let fatalError: string | undefined;
  let transientStreamError: string | undefined;
  let output = "";
  const emit = async (event: Omit<CliEvent, "at">) => {
    const normalized = { ...event, text: redact(event.text).slice(-30_000), at: new Date().toISOString() };
    events.push(normalized);
    if (events.length > 300) events.shift();
    await options.onEvent?.(normalized);
  };
  try {
    options.signal.throwIfAborted();
    if (options.sessionId && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(options.sessionId)) throw new Error("Codex resume requires an explicit session UUID");
    const executable = await resolveCodexExecutable(options.executablePath, env);
    const cleanEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    const codex = new Codex({
      codexPathOverride: executable,
      env: cleanEnv,
      ...(options.isolateMcpServers ? { config: { mcp_servers: {} } } : {}),
    });
    const threadOptions: ThreadOptions = {
      workingDirectory: options.workspace, sandboxMode: "workspace-write", approvalPolicy: "never", skipGitRepoCheck: true,
      ...(options.isolateMcpServers ? { webSearchMode: "disabled" } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.reasoningEffort ? { modelReasoningEffort: options.reasoningEffort as ThreadOptions["modelReasoningEffort"] } : {}),
    };
    const thread = options.sessionId ? codex.resumeThread(options.sessionId, threadOptions) : codex.startThread({ ...threadOptions, threadSource: "h5-game-factory" });
    const turnInput = options.imagePaths?.length
      ? [{ type: "text" as const, text: options.prompt }, ...options.imagePaths.map((imgPath) => ({ type: "local_image" as const, path: imgPath }))]
      : options.prompt;
    const stream = await thread.runStreamed(turnInput, { signal: runController.signal });
    for await (const event of stream.events) {
      options.signal.throwIfAborted();
      switch (event.type) {
        case "thread.started":
          if (options.sessionId && event.thread_id !== options.sessionId) throw new Error("Codex resumed a different session");
          sessionId = event.thread_id;
          await options.onSessionId?.(sessionId);
          await emit({ type: "session", text: sessionId });
          break;
        case "turn.started": await emit({ type: "status", text: "Codex turn started", status: "running" }); break;
        case "item.started": case "item.updated": case "item.completed": {
          const normalized = itemEvent(event.item, event.type);
          if (normalized) await emit(normalized);
          if (event.item.type === "agent_message" && event.type === "item.completed") output = (output + event.item.text + "\n").slice(-30_000);
          break;
        }
        case "turn.completed":
          completed = true;
          transientStreamError = undefined;
          usage = { inputTokens: event.usage.input_tokens, outputTokens: event.usage.output_tokens, cachedInputTokens: event.usage.cached_input_tokens };
          await emit({ type: "usage", text: JSON.stringify(usage), status: "completed" });
          break;
        case "turn.failed":
          fatalError = event.error.message;
          await emit({ type: "error", text: fatalError, status: "failed" });
          break;
        case "error": {
          const isTransientNotice = /^(?:Reconnecting\.\.\.|Codex is ignoring \d+ unrecognized configuration)/i.test(event.message);
          if (!isTransientNotice) transientStreamError = event.message;
          else transientStreamError ||= event.message;
          await emit({
            type: isTransientNotice ? "status" : "error",
            text: event.message,
            status: isTransientNotice ? "reconnecting" : "warning",
          });
          break;
        }
      }
    }
    if (!sessionId || !completed) fatalError ||= transientStreamError || "Codex SDK stream ended without a completed turn and session";
  } catch (cause) {
    runController.abort(cause);
    fatalError = options.signal.aborted ? "Codex turn cancelled" : cause instanceof Error ? cause.message : String(cause);
  } finally {
    options.signal.removeEventListener("abort", abort);
  }
  return { sessionId, exitCode: fatalError ? 1 : 0, completed: completed && !fatalError, output: redact(output), events, usage, ...(fatalError ? { error: redact(fatalError) } : {}) };
}

export const codexSdkAdapter: SdkAdapter = {
  ...provider,
  async probe(options = {}): Promise<SdkProviderStatus> {
    let executable: string;
    let version: string;
    try {
      executable = await resolveCodexExecutable(options.executablePath, options.env);
      version = (await execFileAsync(executable, ["--version"], { env: options.env, windowsHide: true, timeout: 5_000, maxBuffer: 4_000 })).stdout.trim();
    } catch (error) {
      return { ...provider, available: false, models: [], reason: (error as Error).message };
    }
    try {
      const models = await discoverCodexModels(executable, options.env);
      return { ...provider, available: true, executable, version, models, catalogSource: "installed Codex app-server model/list" };
    } catch (error) {
      return { ...provider, available: true, executable, version, models: [], catalogSource: "installed Codex app-server model/list", catalogError: (error as Error).message };
    }
  },
  execute,
};
