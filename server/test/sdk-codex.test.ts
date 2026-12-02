import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadEvent } from "@openai/codex-sdk";

const mocks = vi.hoisted(() => ({ discover: vi.fn(), spawn: vi.fn(), start: vi.fn(), resume: vi.fn(), constructor: vi.fn(), run: vi.fn() }));
vi.mock("../src/cli/discovery.js", () => ({ discoverCli: mocks.discover }));
vi.mock("node:child_process", async (original) => ({ ...await original<typeof import("node:child_process")>(), spawn: mocks.spawn }));
vi.mock("@openai/codex-sdk", () => ({ Codex: class {
  constructor(options: unknown) { mocks.constructor(options); }
  startThread(options: unknown) { mocks.start(options); return { runStreamed: mocks.run }; }
  resumeThread(id: string, options: unknown) { mocks.resume(id, options); return { runStreamed: mocks.run }; }
} }));

import { codexSdkAdapter, discoverCodexModels, normalizeCodexModels } from "../src/sdk/codex.js";
import type { SdkExecuteOptions } from "../src/sdk/types.js";

const session = "12345678-1234-1234-1234-123456789abc";
const otherSession = "22345678-1234-1234-1234-123456789abc";
const usage = { input_tokens: 12, output_tokens: 5, cached_input_tokens: 3, cache_write_input_tokens: 0, reasoning_output_tokens: 0 };
const base: SdkExecuteOptions = { taskId: "game-1", workspace: "D:/isolated/game-1", prompt: "Build game", signal: new AbortController().signal, env: { PATH: "local-path", LOCAL_VALUE: "inherited" } };

function stream(items: ThreadEvent[]) {
  mocks.run.mockImplementation(async () => ({ events: (async function* () { for (const item of items) yield item; })() }));
}
function successfulItems(): ThreadEvent[] { return [
  { type: "thread.started", thread_id: session },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "item_1", type: "agent_message", text: "Game built" } },
  { type: "turn.completed", usage },
]; }
function catalogItem(id = "installed-model") { return {
  id: `${id}-identifier`, model: id, displayName: id, description: "from CLI", defaultReasoningEffort: "provider-effort", isDefault: true,
  supportedReasoningEfforts: [{ reasoningEffort: "provider-effort", description: "Provider-defined effort" }],
}; }

function protocol(handler: (request: { id?: number; method: string; params?: any }) => unknown) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: undefined as unknown as Writable,
    kill: vi.fn(() => true),
  });
  child.stdin = new Writable({ write(chunk, _encoding, callback) {
    for (const line of chunk.toString().trim().split("\n")) {
      const request = JSON.parse(line);
      const result = handler(request);
      if (request.id && result !== undefined) queueMicrotask(() => child.stdout.write(JSON.stringify({ id: request.id, result }) + "\n"));
    }
    callback();
  } });
  mocks.spawn.mockReturnValue(child);
  return child;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.discover.mockResolvedValue({ command: process.execPath, prefixArgs: [], source: "local-install" });
  stream(successfulItems());
});

describe("official Codex SDK execution", () => {
  it("uses the existing native executable, local environment and SDK thread methods", async () => {
    const saveSession = vi.fn();
    const event = vi.fn();
    const result = await codexSdkAdapter.execute({ ...base, onSessionId: saveSession, onEvent: event });
    expect(mocks.constructor).toHaveBeenCalledWith({ codexPathOverride: process.execPath, env: base.env });
    expect(mocks.constructor.mock.calls[0][0]).not.toHaveProperty("apiKey");
    expect(mocks.constructor.mock.calls[0][0]).not.toHaveProperty("baseUrl");
    expect(mocks.start).toHaveBeenCalledWith({ workingDirectory: base.workspace, sandboxMode: "workspace-write", approvalPolicy: "never", skipGitRepoCheck: true, threadSource: "h5-game-factory" });
    expect(mocks.run.mock.calls[0][0]).toBe(base.prompt);
    expect(mocks.run.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(saveSession).toHaveBeenCalledWith(session);
    expect(result).toMatchObject({ completed: true, exitCode: 0, sessionId: session, output: "Game built\n", usage: { inputTokens: 12, outputTokens: 5, cachedInputTokens: 3 } });
    expect(event.mock.calls.map(([e]) => e.type)).toEqual(["session", "status", "message", "usage"]);
  });

  it("resumes the exact session with selected model/effort and never starts a replacement", async () => {
    const result = await codexSdkAdapter.execute({ ...base, sessionId: session, model: "installed-model", reasoningEffort: "high" });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.resume).toHaveBeenCalledWith(session, expect.objectContaining({ model: "installed-model", modelReasoningEffort: "high" }));
    expect(result.completed).toBe(true);
    stream([{ type: "thread.started", thread_id: otherSession }, { type: "turn.completed", usage }]);
    expect((await codexSdkAdapter.execute({ ...base, sessionId: session })).error).toMatch(/different session/);
  });

  it("publishes stable item snapshots and tool output while excluding internal reasoning", async () => {
    stream([
      { type: "thread.started", thread_id: session },
      { type: "item.started", item: { id: "tool-1", type: "command_execution", command: "npm test", aggregated_output: "", status: "in_progress" } },
      { type: "item.updated", item: { id: "tool-1", type: "command_execution", command: "npm test", aggregated_output: "running tests", status: "in_progress" } },
      { type: "item.completed", item: { id: "tool-1", type: "command_execution", command: "npm test", aggregated_output: "tests passed", status: "completed", exit_code: 0 } },
      { type: "item.completed", item: { id: "reason", type: "reasoning", text: "private internal reasoning" } },
      { type: "item.completed", item: { id: "files", type: "file_change", status: "completed", changes: [{ path: "src/game.ts", kind: "add" }] } },
      { type: "turn.completed", usage },
    ]);
    const result = await codexSdkAdapter.execute(base);
    expect(result.events.filter((e) => e.itemId === "tool-1").map((e) => e.status)).toEqual(["in_progress", "in_progress", "completed"]);
    expect(result.events.some((e) => e.toolName === "file_change" && e.text.includes("src/game.ts"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private internal reasoning");
  });

  it("does not count missing completion, SDK errors or callback failure as success", async () => {
    stream([{ type: "thread.started", thread_id: session }]);
    expect((await codexSdkAdapter.execute(base)).error).toMatch(/without a completed turn/);
    stream([{ type: "thread.started", thread_id: session }, { type: "turn.failed", error: { message: "quota exhausted" } }]);
    expect((await codexSdkAdapter.execute(base))).toMatchObject({ completed: false, exitCode: 1, error: "quota exhausted" });
    stream([{ type: "thread.started", thread_id: session }, { type: "error", message: "disconnected mid-stream" }]);
    expect((await codexSdkAdapter.execute(base))).toMatchObject({ completed: false, exitCode: 1, error: "disconnected mid-stream" });
    stream(successfulItems());
    const result = await codexSdkAdapter.execute({ ...base, onSessionId: () => { throw new Error("session persistence unavailable"); } });
    expect(result.error).toMatch(/persistence unavailable/);
    expect(mocks.run.mock.lastCall?.[1].signal.aborted).toBe(true);
  });

  it("recovers cleanly when mid-turn Reconnecting notices are followed by turn.completed and isolates MCP servers when requested", async () => {
    stream([
      { type: "thread.started", thread_id: session },
      { type: "error", message: "Codex is ignoring 2 unrecognized configuration settings" },
      { type: "turn.started" },
      { type: "error", message: "Reconnecting... 2/5 (Selected model is at capacity)" },
      { type: "item.completed", item: { id: "item_ok", type: "agent_message", text: "Recovered and finished" } },
      { type: "turn.completed", usage },
    ]);
    const result = await codexSdkAdapter.execute({
      ...base,
      isolateMcpServers: true,
      imagePaths: ["D:/isolated/game-1/logs/frame1.png"],
    });
    expect(result).toMatchObject({ completed: true, exitCode: 0, sessionId: session, output: "Recovered and finished\n" });
    expect(result.error).toBeUndefined();
    expect(mocks.constructor).toHaveBeenCalledWith(expect.objectContaining({ config: { mcp_servers: {} } }));
    expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ webSearchMode: "disabled" }));
    expect(mocks.run.mock.calls[0][0]).toEqual([
      { type: "text", text: base.prompt },
      { type: "local_image", path: "D:/isolated/game-1/logs/frame1.png" },
    ]);
  });

  it("cancels through the official SDK AbortSignal", async () => {
    const controller = new AbortController();
    let sdkSignal: AbortSignal;
    mocks.run.mockImplementation(async (_prompt, options) => {
      sdkSignal = options.signal;
      return { events: (async function* () {
        yield { type: "thread.started", thread_id: session };
        controller.abort();
        sdkSignal.throwIfAborted();
      })() };
    });
    const result = await codexSdkAdapter.execute({ ...base, signal: controller.signal });
    expect(result).toMatchObject({ completed: false, error: "Codex turn cancelled" });
    expect(sdkSignal!.aborted).toBe(true);
  });

  it("validates explicit resume identities and rejects already-cancelled work", async () => {
    expect((await codexSdkAdapter.execute({ ...base, sessionId: "--last" })).error).toMatch(/UUID/);
    const controller = new AbortController(); controller.abort();
    expect((await codexSdkAdapter.execute({ ...base, signal: controller.signal })).completed).toBe(false);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("bounds retained snapshots and redacts inherited credentials from callback events and results", async () => {
    const items: ThreadEvent[] = [{ type: "thread.started", thread_id: session }];
    for (let i = 0; i < 350; i++) items.push({ type: "item.completed", item: { id: `text-${i}`, type: "agent_message", text: "test-credential " + "x".repeat(200) } });
    items.push({ type: "turn.completed", usage });
    stream(items);
    const event = vi.fn();
    const result = await codexSdkAdapter.execute({ ...base, env: { ...base.env, USER_API_KEY: "test-credential" }, onEvent: event });
    expect(result.events.length).toBeLessThanOrEqual(300);
    expect(result.output.length).toBeLessThanOrEqual(30_000);
    expect(JSON.stringify([result, event.mock.calls])).not.toContain("test-credential");
  });
});

describe("Codex installed CLI model catalog", () => {
  it("copies the official model/effort choices without assuming a hardcoded list", () => {
    expect(normalizeCodexModels([catalogItem()])).toEqual([{
      id: "installed-model", label: "installed-model", description: "from CLI", isDefault: true,
      defaultReasoningEffort: "provider-effort", reasoningEfforts: [{ id: "provider-effort", label: "provider-effort — Provider-defined effort" }],
    }]);
    expect(() => normalizeCodexModels([{ model: "bad", supportedReasoningEfforts: [] }])).toThrow();
  });

  it("handshakes then pages model/list and closes the discovery process", async () => {
    const requests: any[] = [];
    const child = protocol((request) => {
      requests.push(request);
      if (request.method === "initialize") return { userAgent: "codex" };
      if (request.method === "model/list") return request.params.cursor
        ? { data: [catalogItem("second")], nextCursor: null }
        : { data: [catalogItem("first")], nextCursor: "page-2" };
    });
    const models = await discoverCodexModels("installed-codex", base.env);
    expect(models.map((m) => m.id)).toEqual(["first", "second"]);
    expect(requests.map((r) => r.method)).toEqual(["initialize", "initialized", "model/list", "model/list"]);
    expect(requests[3].params).toEqual({ limit: 100, includeHidden: false, cursor: "page-2" });
    expect(mocks.spawn).toHaveBeenCalledWith("installed-codex", ["app-server", "--listen", "stdio://"], expect.objectContaining({ env: base.env, shell: false, windowsHide: true }));
    expect(child.kill).toHaveBeenCalled();
  });

  it("fails discovery on repeated cursors and on timeout", async () => {
    protocol((request) => request.method === "initialize" ? {} : request.method === "model/list" ? { data: [catalogItem()], nextCursor: "repeat" } : undefined);
    await expect(discoverCodexModels("installed-codex", base.env)).rejects.toThrow(/repeated/);
    const child = protocol(() => undefined);
    await expect(discoverCodexModels("installed-codex", base.env, 20)).rejects.toThrow(/timed out/);
    expect(child.kill).toHaveBeenCalled();
  });

  it("marks missing installation unavailable instead of using the SDK's bundled CLI", async () => {
    mocks.discover.mockRejectedValue(new Error("Local CLI not found"));
    const result = await codexSdkAdapter.probe();
    expect(result).toMatchObject({ available: false, models: [], reason: "Local CLI not found" });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
