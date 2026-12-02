import dotenv from "dotenv";
import { existsSync } from "node:fs";
import path from "node:path";

const currentDirectory = path.resolve(process.cwd());
const workspaceRoot = path.resolve(process.env.PROJECT_ROOT || (existsSync(path.join(currentDirectory, "server", "package.json")) ? currentDirectory : path.resolve(currentDirectory, "..")));
// Capture the user's shell environment before loading platform-only settings.
// In particular, legacy .env provider credentials must never override local CLI auth.
export const cliInheritedEnvironment: NodeJS.ProcessEnv = { ...process.env };
dotenv.config({ path: path.resolve(workspaceRoot, process.env.ENV_FILE || (existsSync(path.join(workspaceRoot, ".env.local")) ? ".env.local" : ".env")) });
const sourceRoot = path.resolve(workspaceRoot, process.env.SOURCE_DIR || process.env.SOURCE_ROOT || "source");
const outputRoot = path.resolve(workspaceRoot, process.env.OUTPUT_DIR || "batches");
const logRoot = path.resolve(workspaceRoot, process.env.LOG_DIR || "logs");
const assetsLibraryRoot = path.resolve(workspaceRoot, process.env.ASSETS_LIBRARY_DIR || "assets-library");

export const config = {
  projectRoot: workspaceRoot,
  port: Number(process.env.PORT || 4000),
  redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
  databaseUrl: process.env.DATABASE_URL,
  maxConcurrency: Math.max(1, Math.min(15, Number(process.env.WORKFLOW_MAX_CONCURRENCY || process.env.MAX_CONCURRENCY || 3))),
  batchSize: Math.max(1, Number(process.env.WORKFLOW_BATCH_SIZE || process.env.BATCH_SIZE || 20)),
  maxRepairs: Math.max(0, Number(process.env.WORKFLOW_MAX_REPAIRS || process.env.MAX_REPAIR_ATTEMPTS || 3)),
  agentMode: process.env.AGENT_RUNTIME || "codex-cli",
  agentExecutionMode: process.env.AGENT_EXECUTION_MODE || "local",
  ideasCsvPath: path.resolve(workspaceRoot, process.env.IDEAS_CSV || process.env.IDEAS_CSV_PATH || path.join(sourceRoot, "ideas", "创意玩法清单.csv")),
  productionRoot: outputRoot,
  assetsLibraryRoot,
  sourceRoot,
  logRoot,
  sessionRoot: path.join(logRoot, "agent-sessions"),
  skillsRoot: path.resolve(workspaceRoot, process.env.SKILLS_ROOT || path.join(sourceRoot, "skills")),
  globalPromptPath: path.resolve(workspaceRoot, process.env.GLOBAL_PROMPT_PATH || path.join(sourceRoot, "prompts", "Global-Prompt.md")),
  blenderPath: process.env.BLENDER_PATH || "",
  agentTimeoutMs: Number(process.env.WORKFLOW_TASK_TIMEOUT_MS || process.env.AGENT_TIMEOUT_MS || 30 * 60 * 1000),
  agentModel: process.env.AGENT_MODEL || "",
  agentReasoningEffort: process.env.AGENT_REASONING_EFFORT || "",
  agentCliPath: process.env.AGENT_CLI_PATH || ((!process.env.AGENT_RUNTIME || ["codex-cli", "codex_cli"].includes(process.env.AGENT_RUNTIME)) ? process.env.CODEX_CLI_PATH : "") || "",
  requestLimit: Number(process.env.API_CALLS_PER_MINUTE || 30),
  budgetLimitUsd: Number(process.env.MONTHLY_BUDGET_USD || 100),
};

// Keep startup defaults separate from mutable Dashboard settings. A provider change
// must not make a pinned Codex session inherit another CLI's path/model/options.
export const agentEnvironmentDefaults = {
  runtime: config.agentMode,
  model: config.agentModel,
  reasoningEffort: config.agentReasoningEffort,
  cliPath: config.agentCliPath,
};

export function validateConfig() {
  if (!config.databaseUrl) throw new Error("DATABASE_URL is required");
}
