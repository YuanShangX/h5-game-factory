import type { CliEvent, CliResult } from "../cli/types.js";

/** Platform contract. Execution implementations must call the provider's official SDK. */
export type AgentModel = {
  id: string; label: string; description?: string;
  reasoningEfforts: Array<{ id: string; label: string }>;
  defaultReasoningEffort?: string; isDefault?: boolean;
};
export type SdkCapabilities = { resume: boolean; model: boolean; reasoningEffort: boolean; workspaceSandbox: boolean };
export type SdkProviderStatus = {
  id: string; label: string; sdkPackage: string; available: boolean;
  executable?: string; version?: string; reason?: string;
  models: AgentModel[]; catalogSource?: string; catalogError?: string;
  capabilities: SdkCapabilities;
};
export type SdkExecuteOptions = {
  taskId: string; workspace: string; prompt: string;
  sessionId?: string; model?: string; reasoningEffort?: string;
  isolateMcpServers?: boolean; imagePaths?: string[];
  executablePath?: string; env?: NodeJS.ProcessEnv; signal: AbortSignal;
  onSessionId?: (id: string) => void | Promise<void>;
  onEvent?: (event: CliEvent) => void | Promise<void>;
};
export interface SdkAdapter {
  readonly id: string;
  readonly label: string;
  readonly sdkPackage: string;
  readonly capabilities: SdkCapabilities;
  probe(options?: { executablePath?: string; env?: NodeJS.ProcessEnv }): Promise<SdkProviderStatus>;
  execute(options: SdkExecuteOptions): Promise<CliResult>;
}
