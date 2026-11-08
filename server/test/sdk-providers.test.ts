import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClaudeSdkAdapter } from "../src/sdk/claude.js";
import { createPiSdkAdapter } from "../src/sdk/pi.js";
import type { SdkExecuteOptions } from "../src/sdk/types.js";

const roots: string[] = [];
const sessionId = "12345678-1234-1234-1234-123456789abc";
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function workspace() { const root = await mkdtemp(path.join(os.tmpdir(), "factory-sdk-")); roots.push(root); return root; }
function options(root: string): SdkExecuteOptions { return { taskId: "game-sdk-test", workspace: root, prompt: "实现游戏", signal: new AbortController().signal, env: { PATH: "" } }; }

function claudeFixture(messages: unknown[] = [], models: unknown[] = []) {
  const close = vi.fn();
  const query = vi.fn((request: any) => ({
    close, supportedModels: async () => models,
    async *[Symbol.asyncIterator]() { for (const message of messages) yield message; },
  }));
  const getSessionInfo = vi.fn(async () => ({ sessionId }));
  const load = vi.fn(async () => ({ query, getSessionInfo }) as any);
  return { adapter: createClaudeSdkAdapter(load), load, query, close, getSessionInfo };
}
const claudeResult = (extra: Record<string, unknown> = {}) => ({ type: "result", subtype: "success", is_error: false, session_id: sessionId, result: "完成", usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 1, cache_read_input_tokens: 3 }, total_cost_usd: 0.02, ...extra });
function partial(event: unknown) { return { type: "stream_event", parent_tool_use_id: null, session_id: sessionId, event }; }

describe("official Claude SDK adapter (mock SDK, no model API calls)", () => {
  it("gets each model's own effort list without inventing a global Codex list", async () => {
    const f = claudeFixture([], [
      { value: "opus", displayName: "Opus", description: "model", supportsEffort: true, supportedEffortLevels: ["low", "high", "max"] },
      { value: "haiku", displayName: "Haiku", description: "model", supportsEffort: false },
      { value: "unknown", displayName: "Unknown", description: "older metadata", supportsEffort: true },
    ]);
    const status = await f.adapter.probe({ env: { PATH: "" } });
    expect(status.available).toBe(true);
    expect(status.models.map((model) => model.reasoningEfforts.map((effort) => effort.id))).toEqual([["low", "high", "max"], [], []]);
    expect(status.executable).toBeUndefined();
    expect(status.catalogSource).toContain("SDK bundled Claude Code");
    expect(status.capabilities.workspaceSandbox).toBe(false);
    expect(typeof f.query.mock.calls[0][0].prompt).not.toBe("string");
    expect(f.query.mock.calls[0][0].options.settingSources).toEqual(["user", "project", "local"]);
    expect(f.close).toHaveBeenCalledOnce();
  });

  it("can pass a bundled-runtime probe result directly into execute without treating its label as a path", async () => {
    const root = await workspace(); const f = claudeFixture([claudeResult()]);
    const status = await f.adapter.probe({ env: { PATH: "" } });
    const result = await f.adapter.execute({ ...options(root), executablePath: status.executable });
    expect(result.completed).toBe(true);
    expect(f.query.mock.calls[1][0].options.pathToClaudeCodeExecutable).toBeUndefined();
  });

  it("uses the installed entrypoint when explicitly selected instead of bundling another CLI", async () => {
    const root = await workspace(); const executable = path.join(root, "claude.mjs"); await writeFile(executable, "");
    const f = claudeFixture();
    const status = await f.adapter.probe({ executablePath: executable, env: { PATH: "" } });
    expect(status.executable).toBe(executable);
    expect(f.query.mock.calls[0][0].options.pathToClaudeCodeExecutable).toBe(executable);
  });

  it("streams one stable message snapshot, collects tool results, and checks success flags", async () => {
    const root = await workspace();
    const f = claudeFixture([
      { type: "system", subtype: "init", session_id: sessionId, cwd: root, model: "opus", claude_code_version: "test" },
      partial({ type: "message_start", message: { id: "assistant-1" } }),
      partial({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      partial({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "你" } }),
      partial({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "好" } }),
      { type: "assistant", uuid: "frame-1", session_id: sessionId, message: { id: "assistant-1", content: [{ type: "text", text: "你好" }, { type: "tool_use", id: "tool-1", name: "Write", input: { file_path: "index.html" } }] } },
      { type: "user", session_id: sessionId, message: { content: [{ type: "tool_result", tool_use_id: "tool-1", content: "已写入" }] } },
      claudeResult(),
    ]);
    const seen: any[] = []; const onSessionId = vi.fn();
    const result = await f.adapter.execute({ ...options(root), onSessionId, onEvent: (event) => { seen.push(event); } });
    expect(result.completed).toBe(true);
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(result.usage).toEqual({ inputTokens: 14, outputTokens: 5, cachedInputTokens: 3 });
    expect(new Set(seen.filter((event) => event.type === "message").map((event) => event.itemId)).size).toBe(1);
    expect(result.events.find((event) => event.type === "message")?.text).toBe("你好");
    expect(result.events.find((event) => event.type === "tool")?.status).toBe("completed");
    expect(f.query.mock.calls[0][0].options.permissionMode).toBe("acceptEdits");
    expect(f.query.mock.calls[0][0].options).not.toHaveProperty("apiKey");
  });

  it("rejects API-error success frames and incomplete streams", async () => {
    const root = await workspace();
    const error = await claudeFixture([claudeResult({ is_error: true, result: "authentication_failed" })]).adapter.execute(options(root));
    expect(error.completed).toBe(false); expect(error.error).toContain("authentication_failed");
    const incomplete = await claudeFixture([]).adapter.execute(options(root));
    expect(incomplete.completed).toBe(false); expect(incomplete.error).toMatch(/without a successful result/);
  });

  it("refuses another workspace's session before running and binds an explicit resume", async () => {
    const root = await workspace(); const missing = claudeFixture();
    missing.getSessionInfo.mockResolvedValue(undefined as any);
    const rejected = await missing.adapter.execute({ ...options(root), sessionId });
    expect(rejected.error).toMatch(/does not belong/); expect(missing.query).not.toHaveBeenCalled();
    const valid = claudeFixture([claudeResult()]);
    expect((await valid.adapter.execute({ ...options(root), sessionId })).completed).toBe(true);
    expect(valid.getSessionInfo).toHaveBeenCalledWith(sessionId, { dir: root });
    expect(valid.query.mock.calls[0][0].options.resume).toBe(sessionId);
  });

  it("does not start work after cancellation and bounds returned event history", async () => {
    const root = await workspace(); const controller = new AbortController(); controller.abort();
    const f = claudeFixture();
    expect((await f.adapter.execute({ ...options(root), signal: controller.signal })).completed).toBe(false);
    expect(f.load).not.toHaveBeenCalled();
    const many = claudeFixture([...Array.from({ length: 450 }, (_, n) => ({ type: "tool_progress", session_id: sessionId, tool_use_id: `tool-${n}`, tool_name: "Bash", elapsed_time_seconds: n })), claudeResult()]);
    const result = await many.adapter.execute(options(root));
    expect(result.completed).toBe(true); expect(result.events.length).toBeLessThanOrEqual(300);
  });

  it("passes active cancellation to the official SDK AbortController", async () => {
    const root = await workspace(); const controller = new AbortController(); let sdkSignal: AbortSignal | undefined;
    const close = vi.fn();
    const adapter = createClaudeSdkAdapter(async () => ({ query: (request: any) => {
      sdkSignal = request.options.abortController.signal;
      return { close, async *[Symbol.asyncIterator]() { controller.abort(); yield claudeResult(); } };
    } }) as any);
    const result = await adapter.execute({ ...options(root), signal: controller.signal });
    expect(sdkSignal?.aborted).toBe(true); expect(result.completed).toBe(false); expect(result.error).toContain("cancelled");
    expect(close).toHaveBeenCalledOnce();
  });
});

function piFixture(behavior: "success" | "incomplete" | "failed" | "cancelled" = "success") {
  const models = [{ id: "model-1", provider: "local", name: "Local Reasoner" }, { id: "model-2", provider: "other", name: "Other" }];
  const getAvailable = vi.fn(async () => models);
  const createRuntime = vi.fn(async () => ({ getAvailable, getError: () => undefined }));
  const settings = { getDefaultProvider: () => "local", getDefaultModel: () => "model-1", getDefaultThinkingLevel: () => "high", getModelThinkingLevel: () => undefined };
  let listener: (event: any) => void = () => undefined;
  let prompted = false;
  const session = {
    sessionId, model: models[0], dispose: vi.fn(), abort: vi.fn(async () => undefined),
    subscribe: vi.fn((handler) => { listener = handler; return vi.fn(); }), bindExtensions: vi.fn(async () => undefined),
    getAvailableThinkingLevels: () => ["off", "low", "high"],
    getSessionStats: () => ({ tokens: prompted ? { input: 130, output: 26, cacheRead: 8, cacheWrite: 2 } : { input: 100, output: 20, cacheRead: 5, cacheWrite: 1 } }),
    prompt: vi.fn(async () => {
      const message = { role: "assistant", content: [{ type: "text", text: "开始" }], stopReason: behavior === "failed" ? "error" : "stop", errorMessage: behavior === "failed" ? "upstream unavailable" : undefined };
      listener({ type: "message_start", message });
      listener({ type: "message_update", message, assistantMessageEvent: { type: "text_delta", delta: "开始" } });
      listener({ type: "tool_execution_start", toolCallId: "tool-1", toolName: "write", args: { path: "index.html" } });
      listener({ type: "tool_execution_end", toolCallId: "tool-1", toolName: "write", result: { content: [{ type: "text", text: "已写入" }] }, isError: false });
      listener({ type: "message_end", message: { ...message, content: [{ type: "text", text: "完成游戏" }] } });
      listener({ type: "agent_end", messages: [] });
      if (behavior !== "incomplete") listener({ type: "agent_settled", aborted: behavior === "cancelled" });
      prompted = true;
    }),
  };
  const createAgentSession = vi.fn(async () => ({ session }));
  const sessionManager = { create: vi.fn(() => ({ getCwd: () => "" })), list: vi.fn(async () => [] as any[]), open: vi.fn(() => ({ getCwd: () => "" })) };
  const loaderOptions: any[] = [];
  const sdk = { VERSION: "test", ModelRuntime: { create: createRuntime }, SettingsManager: { create: vi.fn(() => settings) }, SessionManager: sessionManager, createAgentSession,
    DefaultResourceLoader: class { constructor(options: unknown) { loaderOptions.push(options); } async reload() {} },
    getAgentDir: () => "existing-user-pi-config", createCodemodeExtension: () => "codemode", createMcpExtension: () => "mcp", createToolSearchExtension: () => "tool-search" };
  const ai = { getSupportedThinkingLevels: vi.fn((model) => model.provider === "local" ? ["off", "low", "high"] : ["off"]) };
  return { adapter: createPiSdkAdapter(async () => sdk as any, async () => ai as any), sdk, ai, session, sessionManager, loaderOptions, getAvailable, createRuntime, createAgentSession };
}

describe("official Pi SDK adapter (mock SDK, no model API calls)", () => {
  it("uses authenticated model registry and each model's official thinking levels", async () => {
    const f = piFixture(); const status = await f.adapter.probe();
    expect(status.models.map((model) => [model.id, model.reasoningEfforts.map((effort) => effort.id)])).toEqual([["local/model-1", ["off", "low", "high"]], ["other/model-2", ["off"]]]);
    expect(status.models[0].isDefault).toBe(true); expect(status.models[0].defaultReasoningEffort).toBe("high");
    expect(status.capabilities.workspaceSandbox).toBe(false);
    f.getAvailable.mockResolvedValue([]);
    const unavailable = await f.adapter.probe(); expect(unavailable.available).toBe(true); expect(unavailable.catalogError).toContain("没有已配置凭证");
  });

  it("uses SDK sessions with local auth, extensions and stable GUI snapshots", async () => {
    const root = await workspace(); const f = piFixture(); const seen: any[] = []; const onSessionId = vi.fn();
    const result = await f.adapter.execute({ ...options(root), model: "local/model-1", reasoningEffort: "high", onSessionId, onEvent: (event) => { seen.push(event); } });
    expect(result.completed).toBe(true); expect(result.output).toBe("完成游戏");
    expect(result.usage).toEqual({ inputTokens: 34, outputTokens: 6, cachedInputTokens: 3 });
    expect(f.createRuntime.mock.calls[0][0]).toEqual({ signal: expect.any(AbortSignal) });
    expect(f.loaderOptions[0].extensionFactories).toEqual(["codemode", "tool-search", "mcp"]);
    expect(f.loaderOptions[0].agentDir).toBe("existing-user-pi-config");
    expect(f.sessionManager.create).toHaveBeenCalledWith(root, path.join(root, ".factory-sessions", "pi"));
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(new Set(seen.filter((event) => event.type === "message").map((event) => event.itemId)).size).toBe(1);
    expect(result.events.filter((event) => event.type === "message")).toHaveLength(1);
    expect(f.session.dispose).toHaveBeenCalledOnce();
  });

  it.each(["failed", "incomplete", "cancelled"] as const)("rejects %s runs instead of faking a successful turn", async (behavior) => {
    const root = await workspace(); const result = await piFixture(behavior).adapter.execute(options(root));
    expect(result.completed).toBe(false); expect(result.exitCode).toBe(1); expect(result.error).toBeTruthy();
  });

  it("rejects unavailable models or unsupported efforts before calling the model", async () => {
    const root = await workspace(); const f = piFixture();
    expect((await f.adapter.execute({ ...options(root), model: "missing/model" })).error).toContain("unavailable");
    expect((await f.adapter.execute({ ...options(root), model: "other/model-2", reasoningEffort: "xhigh" })).error).toContain("does not support");
    expect(f.createAgentSession).not.toHaveBeenCalled();
  });

  it("resumes only a session from the assigned workspace's SDK storage", async () => {
    const root = await workspace(); const f = piFixture();
    expect((await f.adapter.execute({ ...options(root), sessionId })).error).toContain("does not belong");
    const file = path.join(root, ".factory-sessions", "pi", "session.jsonl"); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, "{}");
    f.sessionManager.list.mockResolvedValue([{ id: sessionId, path: file }]);
    f.sessionManager.open.mockReturnValue({ getCwd: () => root });
    const result = await f.adapter.execute({ ...options(root), sessionId });
    expect(result.completed).toBe(true); expect(f.sessionManager.open).toHaveBeenCalledWith(file, path.dirname(file));
    f.sessionManager.open.mockReturnValue({ getCwd: () => path.dirname(root) });
    expect((await f.adapter.execute({ ...options(root), sessionId })).error).toMatch(/workspace does not match/);
  });

  it("fails delivery if the GUI event persistence callback fails", async () => {
    const root = await workspace(); const result = await piFixture().adapter.execute({ ...options(root), onEvent: async () => { throw new Error("store failed"); } });
    expect(result.completed).toBe(false); expect(result.error).toContain("event persistence failed");
  });

  it("calls the official session abort method when cancelled during a prompt", async () => {
    const root = await workspace(); const f = piFixture(); const controller = new AbortController();
    f.session.prompt.mockImplementation(async () => { controller.abort(); });
    const result = await f.adapter.execute({ ...options(root), signal: controller.signal });
    expect(f.session.abort).toHaveBeenCalledOnce(); expect(f.session.dispose).toHaveBeenCalledOnce();
    expect(result.completed).toBe(false); expect(result.error).toContain("cancelled");
  });
});
