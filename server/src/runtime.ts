import { randomUUID } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { agentEnvironmentDefaults, cliInheritedEnvironment, config } from "./config.js";
import { prisma } from "./db.js";
import { acquireApiCall } from "./rate-limit.js";
import { buildPrompt } from "./agent-prompt.js";
import { providerDefinitions, providerDefinition, canonicalProvider } from "./sdk/registry.js";
import { runSdk, probeSdk, terminateSdkTask, terminateSdkSession, isSdkSessionRunning } from "./sdk/runner.js";
import { persistSessionEvent } from "./session-events.js";
import type { CliEvent } from "./cli/types.js";
import { selectAgentPreferences, validateAgentPreferences } from "./runtime-preferences.js";
import { executeBridge, getBridgeStatus, cancelBridgeTask } from "./cli-bridge/index.js";

export type RuntimeEvent = CliEvent;
export type AgentResult = { sessionId: string; mode: string; exitCode: number; output: string; events: RuntimeEvent[]; usage?: unknown };
export type AssetProvider = "codex-imagegen" | "skills-image2";
export type AgentTask = { taskId: string; ideaId: string; idea: string; styleIndex: number; workspace: string; stage: "plan" | "assets" | "develop" | "repair"; assetProvider?: AssetProvider; assetRequests?: Array<{ id: string; prompt: string }>; failureContext?: string; sessionId?: string; onSessionId?: (id: string) => Promise<void>; onEvent?: (event: RuntimeEvent) => Promise<void> };

// Platform contract; adapters use each provider's official SDK.
export interface AgentRuntime {
  readonly id: string;
  readonly simulation: boolean;
  createSession(task: AgentTask): Promise<string>;
  executeTask(task: AgentTask, sessionId: string): Promise<AgentResult>;
  getSessionStatus(sessionId: string): Promise<string>;
  terminateSession(sessionId: string): Promise<void>;
}

export function terminateAgentSession(sessionId: string) { terminateSdkSession(sessionId); }
export function terminateAgentTask(taskId: string, sessionId?: string) {
  if (config.agentExecutionMode === "host-bridge") void cancelBridgeTask(taskId).catch((error) => console.error("host CLI cancellation failed", error.message));
  terminateSdkTask(taskId);
  if (sessionId) terminateSdkSession(sessionId);
}

export class LocalCliRuntime implements AgentRuntime {
  readonly simulation = false;
  constructor(readonly id: string) { providerDefinition(id); }
  async createSession(task: AgentTask) { return task.sessionId || `pending-${randomUUID()}`; }
  async getSessionStatus(id: string) { return isSdkSessionRunning(id) ? "running" : "not_running"; }
  async terminateSession(id: string) { terminateSdkSession(id); }
  async executeTask(task: AgentTask, _sessionId: string): Promise<AgentResult> {
    providerDefinition(this.id);
    const rows = await prisma.setting.findMany({ where: { key: { in: ["agentRuntime", "agentModel", "agentReasoningEffort", "agentCliPath", "agentProviderProfiles"] } } });
    const saved = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    const preferences = selectAgentPreferences(this.id, saved, agentEnvironmentDefaults);
    validateAgentPreferences(this.id, preferences);
    await acquireApiCall(this.id);
    const eventDirectory = path.join(task.workspace, "reports", "sessions");
    await mkdir(eventDirectory, { recursive: true });
    const eventFile = path.join(eventDirectory, `${Date.now()}-${task.stage}-${randomUUID()}.jsonl`);
    const prompt = await buildPrompt(task);
    const callbacks = {
      onSessionId: task.onSessionId,
      onEvent: async (event: RuntimeEvent) => {
        await appendFile(eventFile, `${JSON.stringify(event)}\n`, "utf8");
        await persistSessionEvent(task.taskId, event);
        await task.onEvent?.(event);
      },
    };
    await persistSessionEvent(task.taskId, { type: "message", role: "system", text: `工作流阶段：${task.stage}\n${prompt}`, at: new Date().toISOString(), itemId: `workflow-${task.stage}-${randomUUID()}` });
    const result = config.agentExecutionMode === "host-bridge"
      ? await executeBridge({ taskId: task.taskId, provider: this.id, workspaceRelative: path.relative(config.productionRoot, task.workspace).split(path.sep).join("/"), prompt, operation: task.stage, sessionId: task.sessionId, model: preferences.model || undefined, reasoningEffort: preferences.reasoningEffort || undefined, timeoutMs: config.agentTimeoutMs }, callbacks)
      : await runSdk(this.id, {
      executablePath: preferences.cliPath || undefined, taskId: task.taskId, workspace: task.workspace,
      prompt, sessionId: task.sessionId,
      model: preferences.model || undefined,
      reasoningEffort: preferences.reasoningEffort || undefined,
      timeoutMs: config.agentTimeoutMs, env: cliInheritedEnvironment,
      ...callbacks,
    });
    return { ...result, output: result.error ? `${result.output}\n${result.error}` : result.output, mode: this.id };
  }
}

export class SimulationRuntime implements AgentRuntime {
  readonly id = "simulation";
  readonly simulation = true;
  async createSession(task: AgentTask) { return task.sessionId || `sim-${randomUUID()}`; }
  async getSessionStatus() { return "simulated"; }
  async terminateSession() { return; }
  async executeTask(task: AgentTask, sessionId: string): Promise<AgentResult> {
    await mkdir(path.join(task.workspace, "reports"), { recursive: true });
    if (task.stage === "plan") {
      await writeFile(path.join(task.workspace, "reports", "agent-plan.json"), JSON.stringify({ runtimeMode: "simulation", disclaimer: "Simulation only; not AI production evidence.", coreLoop: task.idea, assetRequests: [] }, null, 2));
    } else {
      await writeFile(path.join(task.workspace, "reports", "simulation-notice.md"), "# Simulation only\nNo AI game was produced; this task cannot pass production review.\n");
    }
    const output = "Simulation only: no real AI call or production game.";
    return { sessionId, mode: this.id, exitCode: 0, output, events: [{ type: "session", text: output, at: new Date().toISOString() }] };
  }
}

export async function createRuntime(sessionRuntime?: string | null): Promise<AgentRuntime> {
  const setting = await prisma.setting.findUnique({ where: { key: "agentRuntime" } });
  // Resume with the provider that created the session, even after settings change.
  const mode = normalizeAgentRuntimeMode(sessionRuntime || setting?.value || config.agentMode);
  return mode === "simulation" ? new SimulationRuntime() : new LocalCliRuntime(mode);
}

export function normalizeAgentRuntimeMode(value: unknown): string {
  const mode = String(value || "codex-cli").trim().toLowerCase().replaceAll("_", "-");
  if (mode === "simulation" || mode === "simulated") return "simulation";
  providerDefinition(mode); // Unknown providers fail; never silently fall back to simulation.
  return canonicalProvider(mode);
}

export async function getAgentRuntimeStatus(mode: unknown, cliPath?: string) {
  const requestedMode = String(mode || config.agentMode);
  try {
    const runtimeMode = normalizeAgentRuntimeMode(requestedMode);
    if (runtimeMode === "simulation") return { requestedMode, runtimeMode, configured: true, available: true, simulation: true, authentication: "not-applicable", reason: undefined };
    providerDefinition(runtimeMode);
    if (config.agentExecutionMode === "host-bridge") {
      const host = await getBridgeStatus(runtimeMode);
      return { ...host, configured: host.available, executable: host.provider?.executable, capabilities: host.provider?.capabilities, requestedMode, runtimeMode, simulation: false, execution: "host-bridge", authentication: "inherited-unverified" };
    }
    const defaultPath = runtimeMode === agentEnvironmentDefaults.runtime ? agentEnvironmentDefaults.cliPath : "";
    const status = await probeSdk(runtimeMode, (cliPath ?? defaultPath) || undefined, cliInheritedEnvironment);
    return { ...status, requestedMode, runtimeMode, configured: status.available, simulation: false, authentication: "inherited-unverified" };
  } catch (error) {
    return { requestedMode, runtimeMode: requestedMode, configured: false, available: false, simulation: requestedMode === "simulation", authentication: "unverified", reason: error instanceof Error ? error.message : String(error) };
  }
}

export function getRuntimeProviders() {
  return [...providerDefinitions, { id: "simulation", label: "模拟运行", implemented: true }];
}
