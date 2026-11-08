export type CliEvent = {
  type: "stdout" | "stderr" | "session" | "status" | "message" | "tool" | "image_generation" | "error" | "usage";
  text: string;
  at: string;
  role?: "user" | "assistant" | "system";
  itemId?: string;
  status?: string;
  toolName?: string;
  turnId?: string;
  eventId?: string;
};

export type CliUsage = { inputTokens: number; outputTokens: number; cachedInputTokens?: number };
export type CliCommand = { command: string; prefixArgs: string[]; source: string };
export type CliInvocation = {
  workspace: string;
  sessionId?: string;
  model?: string;
  reasoningEffort?: string;
  sandbox?: "workspace-write" | "read-only";
};
export type ParsedCliEvent = { sessionId?: string; completed?: boolean; error?: string; usage?: CliUsage };

/** Provider-specific syntax and protocol belong here, never in workflow code. */
export interface CliAdapter {
  readonly id: string;
  readonly label: string;
  readonly executable: string;
  readonly versionArgs: readonly string[];
  readonly capabilities: { resume: boolean; model: boolean; reasoningEffort: boolean; workspaceSandbox: boolean };
  readonly reasoningEfforts: readonly string[];
  buildArgs(options: CliInvocation): string[];
  parseEvent(line: string): ParsedCliEvent | undefined;
}

export type CliRunOptions = CliInvocation & {
  adapter: CliAdapter;
  command: CliCommand;
  taskId: string;
  prompt: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  onSpawn?: (pid: number) => void;
  onSessionId?: (id: string) => void | Promise<void>;
  onEvent?: (event: CliEvent) => void | Promise<void>;
};
export type CliResult = {
  sessionId: string;
  exitCode: number;
  output: string;
  events: CliEvent[];
  completed: boolean;
  usage?: CliUsage;
  error?: string;
};
