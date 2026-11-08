import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SdkExecuteOptions } from "../src/sdk/types.js";
import type { BridgeCallbacks, BridgeTask } from "../src/cli-bridge/types.js";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(),
  acquireApiCall: vi.fn(),
  buildPrompt: vi.fn(),
  probeSdk: vi.fn(),
  runSdk: vi.fn(),
  executeBridge: vi.fn(),
  getBridgeStatus: vi.fn(),
  cancelBridgeTask: vi.fn(),
  config: {
    agentMode: "codex-cli",
    agentModel: "environment-model",
    agentReasoningEffort: "high",
    agentCliPath: "",
    agentTimeoutMs: 1234,
    agentExecutionMode: "local",
    productionRoot: "",
  },
  defaults: { runtime: "codex-cli", model: "environment-model", reasoningEffort: "high", cliPath: "" },
  inheritedEnvironment: {
    PATH: "user-shell-path",
    CODEX_HOME: "user-owned-codex-home",
    CUSTOM_CLI_SETTING: "keep-existing-environment",
  },
}));

vi.mock("../src/db.js", () => ({ prisma: { setting: { findUnique: mocks.findUnique, findMany: mocks.findMany } } }));
vi.mock("../src/rate-limit.js", () => ({ acquireApiCall: mocks.acquireApiCall }));
vi.mock("../src/agent-prompt.js", () => ({ buildPrompt: mocks.buildPrompt }));
vi.mock("../src/config.js", () => ({ config: mocks.config, cliInheritedEnvironment: mocks.inheritedEnvironment, agentEnvironmentDefaults: mocks.defaults }));
vi.mock("../src/cli-bridge/index.js", () => ({ executeBridge: mocks.executeBridge, getBridgeStatus: mocks.getBridgeStatus, cancelBridgeTask: mocks.cancelBridgeTask }));
vi.mock("../src/sdk/runner.js", () => ({
  probeSdk: mocks.probeSdk, runSdk: mocks.runSdk,
  terminateSdkTask: vi.fn(), terminateSdkSession: vi.fn(), isSdkSessionRunning: vi.fn(() => false),
}));
vi.mock("../src/session-events.js", () => ({ persistSessionEvent: vi.fn() }));

import { createRuntime, getAgentRuntimeStatus, LocalCliRuntime, normalizeAgentRuntimeMode } from "../src/runtime.js";
import type { AgentTask, RuntimeEvent } from "../src/runtime.js";

let workspace: string;
const fixtureCommand = { command: "existing-node", prefixArgs: ["existing-codex.js"], source: "existing-codex.js" };
const fixtureResult = { sessionId: "persisted-session-id", exitCode: 0, completed: true, output: "completed", events: [], usage: { inputTokens: 10, outputTokens: 2 } };
const task = (overrides: Partial<AgentTask> = {}): AgentTask => ({
  taskId: "game-task-001", ideaId: "idea-001", idea: "A game idea", styleIndex: 2,
  workspace, stage: "develop", ...overrides,
});

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.findUnique.mockResolvedValue({ key: "agentRuntime", value: "codex-cli" });
  mocks.findMany.mockResolvedValue([]);
  mocks.acquireApiCall.mockResolvedValue(undefined);
  mocks.buildPrompt.mockResolvedValue("original skill prompt");
  mocks.probeSdk.mockResolvedValue({ available: true, executable: fixtureCommand.source });
  mocks.runSdk.mockResolvedValue(fixtureResult);
  mocks.executeBridge.mockResolvedValue(fixtureResult);
  mocks.getBridgeStatus.mockResolvedValue({ available: true, provider: { id: "codex-cli", executable: "host-installed-codex", capabilities: { resume: true, model: true, reasoningEffort: true, workspaceSandbox: true } } });
  mocks.cancelBridgeTask.mockResolvedValue(undefined);
  mocks.config.agentExecutionMode = "local";
  workspace = await mkdtemp(path.join(os.tmpdir(), "h5-runtime-test-"));
  mocks.config.productionRoot = workspace;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const resolved = path.resolve(workspace);
  // Remove only this test's freshly created directory, including on Windows.
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith("h5-runtime-test-")) {
    throw new Error("Unexpected test cleanup path");
  }
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("local CLI runtime integration boundary", () => {
  it("selects installed CLI execution without a platform CCSwitch credential", async () => {
    vi.stubEnv("CCSWITCH_API_KEY", undefined);
    const runtime = await createRuntime();
    expect(runtime).toBeInstanceOf(LocalCliRuntime);
    expect(runtime.id).toBe("codex-cli");
    expect(runtime.simulation).toBe(false);
    const status = await getAgentRuntimeStatus("codex-cli");
    expect(status).toMatchObject({ available: true, simulation: false, authentication: "inherited-unverified" });
  });

  it("rejects unknown or unimplemented providers rather than silently simulating", async () => {
    mocks.findUnique.mockResolvedValue({ key: "agentRuntime", value: "unimplemented-cli" });
    await expect(createRuntime()).rejects.toThrow("Official SDK adapter is not installed");
    expect(() => normalizeAgentRuntimeMode("unknown-cli")).toThrow("Official SDK adapter is not installed");
    expect(mocks.runSdk).not.toHaveBeenCalled();
  });

  it("pins a resumed task to its original provider after the global selection changes", async () => {
    mocks.findUnique.mockResolvedValue({ key: "agentRuntime", value: "claude-code" });
    const existing = await createRuntime("codex-cli");
    const fresh = await createRuntime();
    expect(existing.id).toBe("codex-cli");
    expect(fresh.id).toBe("claude-code");
    await existing.executeTask(task({ sessionId: "original-session" }), "original-session");
    expect(mocks.runSdk.mock.calls[0][1]).toMatchObject({ sessionId: "original-session" });
  });

  it("assigns distinct pending identities and preserves an existing session identity", async () => {
    const runtime = await createRuntime();
    const first = await runtime.createSession(task());
    const second = await runtime.createSession(task({ taskId: "game-task-002" }));
    expect(first).toMatch(/^pending-/);
    expect(second).not.toBe(first);
    expect(await runtime.createSession(task({ sessionId: "saved-thread" }))).toBe("saved-thread");
  });

  it("leaves model and effort unset when saved values request native CLI defaults", async () => {
    mocks.findMany.mockResolvedValue([
      { key: "agentModel", value: "" }, { key: "agentReasoningEffort", value: "" }, { key: "agentCliPath", value: "" },
    ]);
    const runtime = await createRuntime();
    await runtime.executeTask(task(), await runtime.createSession(task()));
    const invocation = mocks.runSdk.mock.calls[0][1] as SdkExecuteOptions;
    expect(invocation.model).toBeUndefined();
    expect(invocation.reasoningEffort).toBeUndefined();
    expect(invocation.workspace).toBe(workspace);
    expect(invocation.prompt).toBe("original skill prompt");
    expect(mocks.runSdk).toHaveBeenCalledWith("codex-cli", expect.objectContaining({ env: mocks.inheritedEnvironment }));
  });

  it("passes the captured user environment without late platform dotenv credentials", async () => {
    // These represent legacy provider values loaded after the shell snapshot.
    vi.stubEnv("CCSWITCH_API_KEY", "test-only-legacy-provider-key");
    vi.stubEnv("OPENAI_BASE_URL", "https://invalid.example/legacy-provider");
    vi.stubEnv("IMAGEGEN_API_KEY", "test-only-platform-image-key");
    const runtime = await createRuntime();
    await runtime.executeTask(task(), "pending-test");
    const invocation = mocks.runSdk.mock.calls[0][1] as SdkExecuteOptions;
    expect(invocation.env).toEqual(mocks.inheritedEnvironment);
    expect(invocation.env?.CODEX_HOME).toBe("user-owned-codex-home");
    expect(invocation.env).not.toHaveProperty("CCSWITCH_API_KEY");
    expect(invocation.env).not.toHaveProperty("OPENAI_BASE_URL");
    expect(invocation.env).not.toHaveProperty("IMAGEGEN_API_KEY");
    expect(mocks.inheritedEnvironment.CUSTOM_CLI_SETTING).toBe("keep-existing-environment");
  });

  it("persists streamed evidence inside the game directory before forwarding status updates", async () => {
    const event: RuntimeEvent = { type: "status", text: "started development", at: "2026-11-07T00:00:00.000Z" };
    const onSessionId = vi.fn();
    const onEvent = vi.fn(async (received: RuntimeEvent) => {
      const files = await readdir(path.join(workspace, "reports", "sessions"));
      expect(files).toHaveLength(1);
      const persisted = await readFile(path.join(workspace, "reports", "sessions", files[0]), "utf8");
      expect(persisted.trim().split("\n").map((line) => JSON.parse(line))).toEqual([received]);
    });
    mocks.runSdk.mockImplementation(async (_provider: string, options: SdkExecuteOptions) => {
      await options.onSessionId?.("persisted-session-id");
      await options.onEvent?.(event);
      return { ...fixtureResult, events: [event] };
    });
    const runtime = await createRuntime();
    const result = await runtime.executeTask(task({ onEvent, onSessionId }), "pending-test");
    expect(onSessionId).toHaveBeenCalledWith("persisted-session-id");
    expect(onEvent).toHaveBeenCalledWith(event);
    expect(result).toMatchObject({ mode: "codex-cli", sessionId: "persisted-session-id", events: [event], usage: fixtureResult.usage });
    expect(mocks.acquireApiCall).toHaveBeenCalledWith("codex-cli");
  });

  it("reports missing local CLI as unavailable and fails execution without a fallback", async () => {
    mocks.probeSdk.mockRejectedValue(new Error("Local Codex executable not found"));
    const status = await getAgentRuntimeStatus("codex-cli");
    expect(status).toMatchObject({ available: false, configured: false, simulation: false, reason: "Local Codex executable not found" });
    const runtime = await createRuntime();
    mocks.runSdk.mockRejectedValue(new Error("Local Codex executable not found"));
    await expect(runtime.executeTask(task(), "pending-test")).rejects.toThrow("executable not found");
  });
});

describe("Docker to host CLI runtime boundary", () => {
  beforeEach(() => { mocks.config.agentExecutionMode = "host-bridge"; });

  it("reports the host runner's availability without inspecting a CLI inside the container", async () => {
    const status = await getAgentRuntimeStatus("codex-cli");
    expect(status).toMatchObject({ available: true, configured: true, execution: "host-bridge", simulation: false, executable: "host-installed-codex" });
    expect(mocks.getBridgeStatus).toHaveBeenCalledWith("codex-cli");
    expect(mocks.probeSdk).not.toHaveBeenCalled();
    expect(mocks.runSdk).not.toHaveBeenCalled();
  });

  it("routes a relative game workspace and permitted model options to the host", async () => {
    mocks.findMany.mockResolvedValue([
      { key: "agentRuntime", value: "codex-cli" }, { key: "agentModel", value: "selected-model" },
      { key: "agentReasoningEffort", value: "low" }, { key: "agentCliPath", value: "do-not-send-container-executable" },
    ]);
    const runtime = await createRuntime();
    await runtime.executeTask(task({ workspace: path.join(workspace, "Batch-001", "Game-001"), sessionId: "host-session" }), "host-session");
    const [job] = mocks.executeBridge.mock.calls[0] as [BridgeTask, BridgeCallbacks];
    expect(job).toMatchObject({ taskId: "game-task-001", provider: "codex-cli", workspaceRelative: "Batch-001/Game-001", operation: "develop", prompt: "original skill prompt", sessionId: "host-session", model: "selected-model", reasoningEffort: "low", timeoutMs: 1234 });
    expect(job).not.toHaveProperty("cliPath");
    expect(job).not.toHaveProperty("command");
    expect(job).not.toHaveProperty("env");
    expect(job).not.toHaveProperty("workspace");
    expect(mocks.probeSdk).not.toHaveBeenCalled();
    expect(mocks.runSdk).not.toHaveBeenCalled();
  });

  it("keeps a host runner outage as an explicit failure instead of simulation", async () => {
    mocks.getBridgeStatus.mockResolvedValue({ available: false, reason: "Host CLI heartbeat expired" });
    mocks.executeBridge.mockRejectedValue(new Error("Host CLI heartbeat expired"));
    const status = await getAgentRuntimeStatus("codex-cli");
    expect(status).toMatchObject({ configured: false, available: false, simulation: false, execution: "host-bridge", reason: "Host CLI heartbeat expired" });
    const runtime = await createRuntime();
    expect(runtime.simulation).toBe(false);
    await expect(runtime.executeTask(task(), "pending-host")).rejects.toThrow("heartbeat expired");
    expect(mocks.probeSdk).not.toHaveBeenCalled();
    expect(mocks.runSdk).not.toHaveBeenCalled();
  });

  it("persists streamed host events and forwards the original host session ID", async () => {
    const event: RuntimeEvent = { type: "status", text: "host image generation started", at: "2026-11-07T00:00:00.000Z" };
    const onSessionId = vi.fn();
    const onEvent = vi.fn();
    mocks.executeBridge.mockImplementation(async (_job: BridgeTask, callbacks: BridgeCallbacks) => {
      await callbacks.onSessionId?.("host-session-id");
      await callbacks.onEvent?.(event);
      return { ...fixtureResult, sessionId: "host-session-id", events: [event] };
    });
    const runtime = await createRuntime();
    const result = await runtime.executeTask(task({ stage: "assets", onSessionId, onEvent }), "pending-host");
    const files = await readdir(path.join(workspace, "reports", "sessions"));
    expect(files).toHaveLength(1);
    expect(JSON.parse((await readFile(path.join(workspace, "reports", "sessions", files[0]), "utf8")).trim())).toEqual(event);
    expect(onSessionId).toHaveBeenCalledWith("host-session-id");
    expect(onEvent).toHaveBeenCalledWith(event);
    expect(result).toMatchObject({ mode: "codex-cli", sessionId: "host-session-id", exitCode: 0 });
  });
});
