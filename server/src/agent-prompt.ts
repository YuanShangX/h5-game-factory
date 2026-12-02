import type { AgentTask } from "./runtime.js";
import { buildFactoryPrompt } from "./prompts/factory-prompts.js";

export async function buildPrompt(task: AgentTask, interactiveInput?: string) {
  return buildFactoryPrompt(task, interactiveInput);
}
