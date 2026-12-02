import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { BridgeTask } from "./types.js";

export function validateBridgeTask(task: BridgeTask) {
  if (!task || typeof task !== "object") throw new Error("Invalid bridge payload");
  const allowed = new Set(["taskId", "executionId", "provider", "workspaceRelative", "prompt", "operation", "sessionId", "model", "reasoningEffort", "isolateMcpServers", "imagePaths", "timeoutMs"]);
  for (const key of Object.keys(task)) if (!allowed.has(key)) throw new Error(`Unsupported bridge payload field: ${key}`);
  if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(task.taskId)) throw new Error("Invalid bridge task id");
  if (task.executionId !== undefined && !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(task.executionId)) throw new Error("Invalid execution ID");
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(task.provider)) throw new Error("Invalid CLI provider id");
  if (typeof task.prompt !== "string" || !task.prompt || task.prompt.length > 2_000_000) throw new Error("Invalid bridge prompt");
  if (!Number.isInteger(task.timeoutMs) || task.timeoutMs < 100 || task.timeoutMs > 7_200_000) throw new Error("Invalid CLI timeout");
  if (task.operation && !["plan", "greybox", "greybox_fix", "assets", "develop", "critic", "repair", "chat"].includes(task.operation)) throw new Error("Invalid CLI operation");
  if (task.isolateMcpServers !== undefined && typeof task.isolateMcpServers !== "boolean") throw new Error("Invalid MCP isolation option");
  if (task.imagePaths !== undefined) {
    if (!Array.isArray(task.imagePaths) || task.imagePaths.length > 8) throw new Error("Invalid bridge image paths");
    for (const relImg of task.imagePaths) validateRelativeWorkspace(relImg);
  }
  for (const value of [task.sessionId, task.model, task.reasoningEffort]) {
    if (value !== undefined && (typeof value !== "string" || value.length > 2048 || /[\r\n\0]/.test(value))) throw new Error("Invalid CLI option");
  }
  validateRelativeWorkspace(task.workspaceRelative);
}

export function validateRelativeWorkspace(relative: string) {
  if (typeof relative !== "string" || !relative || /[:\0]/.test(relative) || /^[\\/]/.test(relative)) throw new Error("Workspace must be a relative game directory");
  const parts = relative.split(/[\\/]/);
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error("Workspace traversal is not allowed");
}

export async function resolveBridgeWorkspace(productionRoot: string, relative: string) {
  validateRelativeWorkspace(relative);
  const root = await realpath(productionRoot);
  const candidate = await realpath(path.resolve(root, ...relative.split(/[\\/]/)));
  const remaining = path.relative(root, candidate);
  if (!remaining || remaining === ".." || remaining.startsWith(`..${path.sep}`) || path.isAbsolute(remaining)) throw new Error("CLI workspace escapes the production root");
  if (!(await stat(candidate)).isDirectory()) throw new Error("CLI workspace must be a directory");
  return candidate;
}

/** Only the fixed Compose mount points are translated; jobs cannot add mappings. */
export function rewriteBridgePrompt(prompt: string, sourceRoot: string, productionRoot: string, assetsLibraryRoot?: string) {
  let next = prompt.replaceAll("/app/source", sourceRoot).replaceAll("/app/batches", productionRoot);
  if (assetsLibraryRoot) next = next.replaceAll("/app/assets-library", assetsLibraryRoot);
  return next;
}
