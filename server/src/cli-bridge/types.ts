import type { CliEvent, CliResult } from "../cli/types.js";

export const BRIDGE_QUEUE = "h5-cli-execution";
export const INSTALL_QUEUE = "h5-cli-install";
export const INSTALL_LOCK_PREFIX = "h5-cli-install:active:";
export const installStateKey = (installId: string) => `h5-cli-install:state:${installId}`;
export const BRIDGE_HEARTBEAT = "h5-cli-bridge:host";
export const BRIDGE_LEADER = "h5-cli-bridge:leader";
export const BRIDGE_CANCELLATIONS = "h5-cli-bridge:cancellations";
export const taskJobKey = (taskId: string) => `h5-cli-bridge:task:${taskId}`;
export const eventStreamKey = (jobId: string) => `h5-cli-bridge:events:${jobId}`;
export const cancellationKey = (jobId: string) => `h5-cli-bridge:cancel:${jobId}`;

export type BridgeTask = {
  taskId: string;
  executionId?: string;
  provider: string;
  workspaceRelative: string;
  prompt: string;
  operation?: "plan" | "greybox" | "greybox_fix" | "assets" | "develop" | "critic" | "repair" | "chat";
  sessionId?: string;
  model?: string;
  reasoningEffort?: string;
  isolateMcpServers?: boolean;
  imagePaths?: string[];
  timeoutMs: number;
};
export type BridgeCallbacks = {
  onSessionId?: (id: string) => void | Promise<void>;
  onEvent?: (event: CliEvent) => void | Promise<void>;
};
export type BridgeProviderStatus = {
  label?: string; sdkPackage?: string; models?: import("../sdk/types.js").AgentModel[]; catalogSource?: string; catalogError?: string;
  id: string;
  available: boolean;
  cliInstalled?: boolean;
  cliVersion?: string;
  cliExecutable?: string;
  executable?: string;
  version?: string;
  reason?: string;
  capabilities: { resume: boolean; model: boolean; reasoningEffort: boolean; workspaceSandbox: boolean };
  reasoningEfforts: readonly string[];
};
export type BridgeHeartbeat = {
  hostId: string;
  pid: number;
  startedAt: string;
  heartbeatAt: string;
  productionRoot: string;
  sourceRoot: string;
  concurrency: number;
  providers: BridgeProviderStatus[];
  blender?: { available: boolean; executable?: string; version?: string; reason?: string };
  runningTaskIds: string[];
};
export type CliInstallJob = { installId: string; provider: "codex-cli" | "claude-code" | "pi-cli" };
export type BridgeResult = CliResult;
