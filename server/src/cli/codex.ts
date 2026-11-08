import type { CliAdapter, CliInvocation, ParsedCliEvent } from "./types.js";

export const codexAdapter: CliAdapter = {
  id: "codex-cli",
  label: "本机 Codex CLI",
  executable: "codex",
  versionArgs: ["--version"],
  capabilities: { resume: true, model: true, reasoningEffort: true, workspaceSandbox: true },
  reasoningEfforts: ["minimal", "low", "medium", "high", "xhigh"],
  buildArgs(options: CliInvocation) {
    const effort = options.reasoningEffort?.trim();
    if (effort && !this.reasoningEfforts.includes(effort)) throw new Error(`Unsupported Codex reasoning effort: ${effort}`);
    // exec owns --sandbox/--cd; resume does not accept those options itself.
    const args = ["exec", "--sandbox", options.sandbox || "workspace-write", "--cd", options.workspace];
    if (options.sessionId) args.push("resume");
    args.push("--json", "--skip-git-repo-check", "-c", 'approval_policy="never"');
    if (options.model?.trim()) args.push("--model", options.model.trim());
    if (effort) args.push("-c", `model_reasoning_effort=${JSON.stringify(effort)}`);
    if (options.sessionId) {
      // Never use --last: concurrent games must resume only their own persisted session.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.sessionId)) {
        throw new Error("Codex resume requires a persisted thread UUID");
      }
      args.push(options.sessionId);
    }
    return [...args, "-"];
  },
  parseEvent(line: string): ParsedCliEvent | undefined {
    let event: Record<string, any>;
    try { event = JSON.parse(line); } catch { return undefined; }
    if (!event || typeof event !== "object" || Array.isArray(event)) return undefined;
    if (event.type === "thread.started") {
      const sessionId = event.thread_id ?? event.thread?.id;
      if (typeof sessionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return { error: "CLI emitted an invalid thread identifier" };
      return { sessionId };
    }
    if (event.type === "turn.completed") {
      const usage = event.usage;
      return {
        completed: true,
        ...(usage ? { usage: {
          inputTokens: Number(usage.input_tokens) || 0,
          outputTokens: Number(usage.output_tokens) || 0,
          cachedInputTokens: Number(usage.cached_input_tokens) || 0,
        } } : {}),
      };
    }
    if (event.type === "turn.failed") return { error: String(event.error?.message || event.message || "CLI turn failed") };
    // Standalone error events can be retriable transport notices. turn.failed / exit status
    // is definitive; retaining raw error events lets operators see reconnection attempts.
    return undefined;
  },
};
