import path from "node:path";
import type { ModelInfo, Options, Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { discoverCli } from "../cli/discovery.js";
import type { CliEvent, CliResult } from "../cli/types.js";
import type { AgentModel, SdkAdapter, SdkExecuteOptions } from "./types.js";

type ClaudeSdk = Pick<typeof import("@anthropic-ai/claude-agent-sdk"), "query" | "getSessionInfo">;
const capabilities = { resume: true, model: true, reasoningEffort: true, workspaceSandbox: false };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function claudeModels(models: ModelInfo[]): AgentModel[] {
  return models.map((model) => ({
    id: model.value, label: model.displayName, description: model.description,
    reasoningEfforts: model.supportsEffort === false ? [] : (model.supportedEffortLevels ?? []).map((id) => ({ id, label: id })),
  }));
}

/** An idle input stream requests SDK initialization without submitting a billable prompt. */
async function* idlePrompt(signal: AbortSignal): AsyncGenerator<SDKUserMessage> {
  if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

async function baseOptions(options: { executablePath?: string; env?: NodeJS.ProcessEnv }): Promise<{ options: Options; executable?: string }> {
  let executable: string | undefined;
  try {
    const resolved = await discoverCli({ executable: "claude" }, options.executablePath, options.env);
    executable = resolved.prefixArgs[0] || resolved.command;
  } catch (error) { if (options.executablePath) throw error; }
  return { executable, options: {
    settingSources: ["user", "project", "local"],
    systemPrompt: { type: "preset", preset: "claude_code" },
    ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
    ...(options.env ? { env: options.env } : {}),
  } };
}

function textContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((block: unknown) => block && typeof block === "object" && "type" in block && block.type === "text" && "text" in block ? [String(block.text)] : []).join("\n");
}

type StreamBlock = { type: string; text: string; toolId?: string; name?: string; input?: string };

/** Official Claude Agent SDK execution. No hand-written CLI protocol or command flags. */
export function createClaudeSdkAdapter(load: () => Promise<ClaudeSdk> = () => import("@anthropic-ai/claude-agent-sdk")): SdkAdapter {
  return {
    id: "claude-code", label: "Claude Code", sdkPackage: "@anthropic-ai/claude-agent-sdk", capabilities,
    async probe(options = {}) {
      const base = { id: this.id, label: this.label, sdkPackage: this.sdkPackage, capabilities, executable: options.executablePath };
      const controller = new AbortController();
      let query: Query | undefined;
      const timeout = setTimeout(() => controller.abort(), 25_000);
      try {
        const sdk = await load();
        const resolved = await baseOptions(options);
        base.executable = resolved.executable;
        query = sdk.query({ prompt: idlePrompt(controller.signal), options: { ...resolved.options, abortController: controller, tools: [] } });
        const models = claudeModels(await query.supportedModels());
        return { ...base, available: true, models, catalogSource: `Claude Agent SDK Query.supportedModels() (${resolved.executable ? "local Claude Code" : "SDK bundled Claude Code"})`, ...(models.length ? {} : { catalogError: "Claude SDK 未返回可用模型；请检查本机 Claude 登录与提供商配置。" }) };
      } catch (error) {
        return { ...base, available: false, models: [], reason: errorText(error), catalogError: errorText(error) };
      } finally {
        clearTimeout(timeout); controller.abort(); query?.close();
      }
    },
    async execute(options: SdkExecuteOptions): Promise<CliResult> {
      const events: CliEvent[] = [];
      const emit = async (event: Omit<CliEvent, "at">) => {
        const value: CliEvent = { ...event, text: event.text.slice(-80_000), at: new Date().toISOString() };
        const previous = value.itemId ? events.findIndex((entry) => entry.itemId === value.itemId && entry.type === value.type) : -1;
        if (previous >= 0) events[previous] = value; else events.push(value);
        if (events.length > 300) events.shift();
        await options.onEvent?.(value);
      };
      const controller = new AbortController();
      const abort = () => controller.abort();
      options.signal.addEventListener("abort", abort, { once: true });
      if (options.signal.aborted) controller.abort();
      let query: Query | undefined;
      let sessionId = options.sessionId || "", output = "", completed = false, failure = "";
      let usage: CliResult["usage"];
      const activeMessages = new Map<string, string>();
      const blocksByMessage = new Map<string, Map<number, StreamBlock>>();
      const seenAssistantFrames = new Set<string>();
      const publishMessage = async (id: string, status: string) => {
        const text = [...(blocksByMessage.get(id)?.values() || [])].filter((block) => block.type === "text").map((block) => block.text).join("\n");
        if (text) await emit({ type: "message", role: "assistant", itemId: `assistant:${id}`, text, status });
      };
      const bindSession = async (id: string) => {
        if (sessionId && sessionId !== id) throw new Error("Claude SDK returned a different session ID; refusing cross-session results");
        if (!sessionId) { sessionId = id; await options.onSessionId?.(id); await emit({ type: "session", text: id }); }
      };
      try {
        if (controller.signal.aborted) throw new Error("Claude SDK execution cancelled");
        const sdk = await load();
        if (sessionId) {
          if (!uuid.test(sessionId)) throw new Error("Claude session ID must be a UUID");
          const info = await sdk.getSessionInfo(sessionId, { dir: options.workspace });
          if (!info) throw new Error("Claude session does not belong to this workspace or its transcript is missing");
        }
        const resolved = await baseOptions(options);
        query = sdk.query({ prompt: options.prompt, options: {
          ...resolved.options, cwd: options.workspace, abortController: controller,
          includePartialMessages: true, permissionMode: "acceptEdits",
          ...(sessionId ? { resume: sessionId } : {}),
          ...(options.model ? { model: options.model } : {}),
          ...(options.reasoningEffort ? { effort: options.reasoningEffort as Options["effort"] } : {}),
          canUseTool: async (toolName, _input, request) => {
            const message = `工具 ${toolName} 需要本机 Claude 权限规则授权${request.blockedPath ? `：${request.blockedPath}` : ""}。本次调用已拒绝，请配置规则后重试。`;
            await emit({ type: "error", text: message, toolName, status: "permission_denied" });
            return { behavior: "deny", message };
          },
        } });
        for await (const message of query) {
          if ("session_id" in message && message.session_id) await bindSession(message.session_id);
          if (message.type === "system" && message.subtype === "init") {
            if (path.resolve(message.cwd) !== path.resolve(options.workspace)) throw new Error("Claude SDK initialized outside the assigned workspace");
            await emit({ type: "status", text: `Claude ${message.claude_code_version} · ${message.model}`, status: "running" });
          } else if (message.type === "stream_event") {
            const event = message.event;
            const parent = message.parent_tool_use_id || "main";
            if (event.type === "message_start") {
              activeMessages.set(parent, event.message.id); blocksByMessage.set(event.message.id, new Map());
              if (blocksByMessage.size > 300) blocksByMessage.delete(blocksByMessage.keys().next().value!);
            }
            const id = activeMessages.get(parent);
            if (!id) continue;
            const blocks = blocksByMessage.get(id)!;
            if (event.type === "content_block_start") {
              const content = event.content_block;
              const block: StreamBlock = { type: content.type, text: content.type === "text" ? content.text : "" };
              if (content.type === "tool_use") { block.toolId = content.id; block.name = content.name; block.input = ""; }
              blocks.set(event.index, block);
              if (content.type === "thinking") await emit({ type: "status", text: "Claude 正在推理", status: "reasoning" });
              if (block.toolId) await emit({ type: "tool", itemId: block.toolId, toolName: block.name, text: block.name || "工具调用", status: "running" });
              await publishMessage(id, "streaming");
            } else if (event.type === "content_block_delta") {
              const block = blocks.get(event.index);
              if (!block) continue;
              if (event.delta.type === "text_delta") { block.text = (block.text + event.delta.text).slice(-80_000); await publishMessage(id, "streaming"); }
              if (event.delta.type === "input_json_delta" && block.toolId) {
                block.input = ((block.input || "") + event.delta.partial_json).slice(-80_000);
                await emit({ type: "tool", itemId: block.toolId, toolName: block.name, text: `${block.name}\n${block.input}`, status: "running" });
              }
            } else if (event.type === "message_stop") await publishMessage(id, "completed");
          } else if (message.type === "assistant") {
            if (seenAssistantFrames.has(message.uuid)) continue;
            seenAssistantFrames.add(message.uuid);
            if (seenAssistantFrames.size > 1000) seenAssistantFrames.delete(seenAssistantFrames.values().next().value!);
            if (message.error) { failure = message.error; await emit({ type: "error", text: message.error }); }
            const id = message.message.id;
            const blocks = blocksByMessage.get(id) || new Map<number, StreamBlock>();
            blocksByMessage.set(id, blocks);
            for (const content of message.message.content) {
              if (content.type === "text" && ![...blocks.values()].some((block) => block.type === "text" && block.text === content.text)) blocks.set(blocks.size, { type: "text", text: content.text });
              if (content.type === "tool_use") await emit({ type: "tool", itemId: content.id, toolName: content.name, text: `${content.name}\n${JSON.stringify(content.input, null, 2)}`, status: "running" });
            }
            await publishMessage(id, message.aborted ? "cancelled" : "completed");
          } else if (message.type === "user") {
            if (Array.isArray(message.message.content)) for (const block of message.message.content) {
              if (block.type === "tool_result") await emit({ type: "tool", itemId: block.tool_use_id, text: textContent(block.content), status: block.is_error ? "failed" : "completed" });
            }
          } else if (message.type === "tool_progress") {
            await emit({ type: "status", itemId: message.tool_use_id, toolName: message.tool_name, text: `${message.tool_name} 已运行 ${message.elapsed_time_seconds}s`, status: "running" });
          } else if (message.type === "result") {
            completed = message.subtype === "success" && !message.is_error;
            output = message.subtype === "success" ? message.result : message.errors.join("\n");
            failure = completed ? "" : output || `Claude turn failed: ${message.subtype}`;
            // SDK documents usage as per-turn main-agent usage; modelUsage may include prior resumed turns.
            usage = { inputTokens: message.usage.input_tokens + (message.usage.cache_creation_input_tokens || 0) + (message.usage.cache_read_input_tokens || 0), outputTokens: message.usage.output_tokens, cachedInputTokens: message.usage.cache_read_input_tokens || 0 };
            await emit({ type: "usage", text: JSON.stringify({ ...usage, scope: "main-agent-turn", estimatedSessionCostUsd: message.total_cost_usd }) });
            await emit({ type: completed ? "status" : "error", text: completed ? "Claude 回合完成" : failure, status: completed ? "completed" : "failed" });
          } else if (message.type === "system" && message.subtype === "api_retry") {
            await emit({ type: "status", text: "Claude API 自动重试中", status: "retrying" });
          }
        }
        if (controller.signal.aborted) { completed = false; failure = "Claude SDK execution cancelled"; }
        if (!completed && !failure) failure = "Claude SDK ended without a successful result event";
        if (!sessionId) { completed = false; failure ||= "Claude SDK did not return a session ID"; }
      } catch (error) {
        completed = false; failure = controller.signal.aborted ? "Claude SDK execution cancelled" : errorText(error);
        await emit({ type: "error", text: failure, status: controller.signal.aborted ? "cancelled" : "failed" });
      } finally {
        options.signal.removeEventListener("abort", abort); query?.close(); controller.abort();
      }
      return { sessionId, output, completed, exitCode: completed ? 0 : 1, events, usage, ...(failure ? { error: failure } : {}) };
    },
  };
}

export const claudeSdkAdapter = createClaudeSdkAdapter();
