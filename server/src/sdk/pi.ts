import path from "node:path";
import { mkdir, realpath } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { CliEvent, CliResult } from "../cli/types.js";
import type { SdkAdapter, SdkExecuteOptions } from "./types.js";

type PiSdk = Pick<typeof import("@earendil-works/pi-coding-agent"), "createAgentSession" | "ModelRuntime" | "SessionManager" | "SettingsManager" | "DefaultResourceLoader" | "getAgentDir" | "createCodemodeExtension" | "createMcpExtension" | "createToolSearchExtension" | "VERSION">;
type PiAi = Pick<typeof import("@earendil-works/pi-ai"), "getSupportedThinkingLevels">;
const capabilities = { resume: true, model: true, reasoningEffort: true, workspaceSandbox: false };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const modelKey = (model: Model<Api>) => `${model.provider}/${model.id}`;
function textContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((block: unknown) => block && typeof block === "object" && "type" in block && block.type === "text" && "text" in block ? [String(block.text)] : []).join("\n");
}
function safeDisplay(value: unknown): string {
  if (value && typeof value === "object" && "content" in value) return textContent(value.content) || JSON.stringify(value);
  return typeof value === "string" ? value : JSON.stringify(value) || "";
}

/** Uses the same official SDK/package as the installed Pi CLI, including its local model/auth registry. */
export function createPiSdkAdapter(
  load: () => Promise<PiSdk> = () => import("@earendil-works/pi-coding-agent"),
  loadAi: () => Promise<PiAi> = () => import("@earendil-works/pi-ai"),
): SdkAdapter {
  return {
    id: "pi-cli", label: "Pi", sdkPackage: "@earendil-works/pi-coding-agent", capabilities,
    async probe() {
      const base = { id: this.id, label: this.label, sdkPackage: this.sdkPackage, capabilities };
      try {
        const [sdk, ai] = await Promise.all([load(), loadAi()]);
        const runtime = await sdk.ModelRuntime.create();
        const settings = sdk.SettingsManager.create(process.cwd());
        const available = await runtime.getAvailable();
        const models = available.map((model) => {
          const levels = ai.getSupportedThinkingLevels(model);
          const configured = settings.getModelThinkingLevel(model.provider, model.id) ?? settings.getDefaultThinkingLevel();
          return { id: modelKey(model), label: `${model.name} · ${model.provider}`, reasoningEfforts: levels.map((id) => ({ id, label: id })),
            ...(configured && levels.includes(configured) ? { defaultReasoningEffort: configured } : {}),
            isDefault: settings.getDefaultProvider() === model.provider && settings.getDefaultModel() === model.id };
        });
        const catalogError = runtime.getError() || (models.length ? undefined : "Pi SDK 已安装，但本机 Pi 没有已配置凭证的可用模型。请先在 Pi CLI 登录或配置提供商。");
        return { ...base, version: sdk.VERSION, available: true, models, catalogSource: "Pi ModelRuntime.getAvailable() + pi-ai.getSupportedThinkingLevels(model)", ...(catalogError ? { catalogError } : {}) };
      } catch (error) {
        return { ...base, available: false, models: [], reason: errorText(error), catalogError: errorText(error) };
      }
    },
    async execute(options: SdkExecuteOptions): Promise<CliResult> {
      const events: CliEvent[] = [];
      const pendingEvents: CliEvent[] = [];
      let delivery: Promise<void> | undefined;
      let eventFailure: unknown;
      const drainEvents = () => {
        if (delivery) return;
        delivery = (async () => {
          while (pendingEvents.length) {
            const next = pendingEvents.shift()!;
            try { await options.onEvent?.(next); }
            catch (error) { eventFailure ||= error; }
          }
        })().finally(() => { delivery = undefined; if (pendingEvents.length) drainEvents(); });
      };
      const emit = (event: Omit<CliEvent, "at">) => {
        const value: CliEvent = { ...event, text: event.text.slice(-80_000), at: new Date().toISOString() };
        const previous = value.itemId ? events.findIndex((entry) => entry.itemId === value.itemId && entry.type === value.type) : -1;
        if (previous >= 0) events[previous] = value; else events.push(value);
        if (events.length > 300) events.shift();
        // Pi subscriptions are synchronous. Coalesce pending snapshots rather than
        // retaining an unbounded Promise chain when IPC/log persistence is slower.
        const pending = value.itemId ? pendingEvents.findIndex((entry) => entry.itemId === value.itemId && entry.type === value.type) : -1;
        if (pending >= 0) pendingEvents[pending] = value; else pendingEvents.push(value);
        if (pendingEvents.length > 300) pendingEvents.shift();
        drainEvents();
      };
      let session: AgentSession | undefined, unsubscribe: (() => void) | undefined;
      let sessionId = options.sessionId || "", output = "", failure = "", completed = false;
      let usage: CliResult["usage"], settled = false, assistantFinished = false, latestAssistantError = "";
      let currentMessage = "";
      const turnId = randomUUID();
      const abort = () => { if (session) void session.abort().catch((error) => { failure ||= errorText(error); }); };
      options.signal.addEventListener("abort", abort, { once: true });
      const consume = (event: AgentSessionEvent) => {
        if (event.type === "message_start" && event.message.role === "assistant") currentMessage = `assistant:${randomUUID()}`;
        if ((event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") {
          currentMessage ||= `assistant:${randomUUID()}`;
          const text = textContent(event.message.content);
          if (text) emit({ type: "message", role: "assistant", itemId: currentMessage, turnId, text, status: event.type === "message_end" ? "completed" : "streaming" });
          if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_start") emit({ type: "status", text: "Pi 正在推理", status: "reasoning", turnId });
          if (event.type === "message_end") {
            assistantFinished = true; output = text;
            latestAssistantError = event.message.stopReason === "error" || event.message.stopReason === "aborted" ? event.message.errorMessage || `Pi assistant stopped: ${event.message.stopReason}` : "";
            if (latestAssistantError) emit({ type: "error", text: latestAssistantError, status: "failed", turnId });
          }
        }
        if (event.type === "tool_execution_start") emit({ type: "tool", itemId: event.toolCallId, toolName: event.toolName, text: `${event.toolName}\n${safeDisplay(event.args)}`, status: "running", turnId });
        if (event.type === "tool_execution_update") emit({ type: "tool", itemId: event.toolCallId, toolName: event.toolName, text: safeDisplay(event.partialResult), status: "running", turnId });
        if (event.type === "tool_execution_end") emit({ type: "tool", itemId: event.toolCallId, toolName: event.toolName, text: safeDisplay(event.result), status: event.isError ? "failed" : "completed", turnId });
        if (event.type === "agent_settled") { settled = !event.aborted; if (event.aborted) failure = "Pi SDK execution cancelled"; }
        if (event.type === "auto_retry_start") emit({ type: "status", text: `Pi 自动重试 ${event.attempt}/${event.maxAttempts}：${event.errorMessage}`, status: "retrying", turnId });
        if (event.type === "auto_retry_end" && !event.success) failure = event.finalError || "Pi automatic retry exhausted";
        if (event.type === "compaction_start") emit({ type: "status", text: "Pi 正在压缩会话上下文", status: "compacting", turnId });
      };
      try {
        if (options.signal.aborted) throw new Error("Pi SDK execution cancelled");
        const [sdk, ai] = await Promise.all([load(), loadAi()]);
        const workspace = await realpath(options.workspace);
        const sessionDir = path.join(workspace, ".factory-sessions", "pi");
        await mkdir(sessionDir, { recursive: true });
        const resolvedSessionDir = await realpath(sessionDir);
        const relative = path.relative(workspace, resolvedSessionDir);
        if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Pi session directory escapes the assigned workspace");
        let sessionManager;
        if (sessionId) {
          const saved = (await sdk.SessionManager.list(workspace, resolvedSessionDir, undefined, options.signal)).find((entry) => entry.id === sessionId);
          if (!saved) throw new Error("Pi session does not belong to this task workspace or its transcript is missing");
          const savedPath = await realpath(saved.path);
          const savedRelative = path.relative(resolvedSessionDir, savedPath);
          if (savedRelative.startsWith("..") || path.isAbsolute(savedRelative)) throw new Error("Pi session transcript escapes its storage directory");
          sessionManager = sdk.SessionManager.open(savedPath, resolvedSessionDir);
          if (path.resolve(sessionManager.getCwd()) !== path.resolve(workspace)) throw new Error("Pi session workspace does not match this task");
        } else sessionManager = sdk.SessionManager.create(workspace, resolvedSessionDir);
        const runtime = await sdk.ModelRuntime.create({ signal: options.signal });
        let selectedModel: Model<Api> | undefined;
        if (options.model) {
          selectedModel = (await runtime.getAvailable()).find((model) => modelKey(model) === options.model);
          if (!selectedModel) throw new Error(`Pi model is unavailable in the local authenticated catalog: ${options.model}`);
        }
        if (selectedModel && options.reasoningEffort && !ai.getSupportedThinkingLevels(selectedModel).includes(options.reasoningEffort as ModelThinkingLevel)) throw new Error(`Pi model ${options.model} does not support thinking level ${options.reasoningEffort}`);
        const settingsManager = sdk.SettingsManager.create(workspace);
        const resourceLoader = new sdk.DefaultResourceLoader({ cwd: workspace, agentDir: sdk.getAgentDir(), settingsManager,
          extensionFactories: [sdk.createCodemodeExtension(), sdk.createToolSearchExtension(), sdk.createMcpExtension()] });
        await resourceLoader.reload();
        if (options.signal.aborted) throw new Error("Pi SDK execution cancelled");
        const created = await sdk.createAgentSession({ cwd: workspace, sessionManager, modelRuntime: runtime, settingsManager, resourceLoader,
          ...(selectedModel ? { model: selectedModel } : {}),
          ...(options.reasoningEffort ? { thinkingLevel: options.reasoningEffort as ModelThinkingLevel } : {}) });
        session = created.session;
        if (sessionId && session.sessionId !== sessionId) throw new Error("Pi SDK returned a different session ID");
        sessionId = session.sessionId;
        await options.onSessionId?.(sessionId);
        emit({ type: "session", text: sessionId });
        unsubscribe = session.subscribe(consume);
        await session.bindExtensions({ onError: (error) => emit({ type: "error", text: safeDisplay(error), status: "extension_error" }) });
        if (options.reasoningEffort && !session.getAvailableThinkingLevels().includes(options.reasoningEffort as ModelThinkingLevel)) throw new Error(`Pi selected model does not support thinking level ${options.reasoningEffort}`);
        if (created.modelFallbackMessage) emit({ type: "status", text: created.modelFallbackMessage, status: "model_fallback" });
        if (options.signal.aborted) throw new Error("Pi SDK execution cancelled");
        const before = session.getSessionStats().tokens;
        emit({ type: "status", text: `Pi ${sdk.VERSION} · ${session.model ? modelKey(session.model) : "未选择模型"}`, status: "running" });
        await session.prompt(options.prompt);
        const after = session.getSessionStats().tokens;
        usage = { inputTokens: Math.max(0, after.input + after.cacheRead + after.cacheWrite - before.input - before.cacheRead - before.cacheWrite), outputTokens: Math.max(0, after.output - before.output), cachedInputTokens: Math.max(0, after.cacheRead - before.cacheRead) };
        emit({ type: "usage", text: JSON.stringify(usage), turnId });
        completed = settled && assistantFinished && !latestAssistantError && !failure && !options.signal.aborted;
        if (!completed) failure ||= options.signal.aborted ? "Pi SDK execution cancelled" : latestAssistantError || "Pi SDK ended without a successfully settled assistant turn";
        emit({ type: completed ? "status" : "error", text: completed ? "Pi 回合完成" : failure, status: completed ? "completed" : "failed", turnId });
      } catch (error) {
        completed = false; failure = options.signal.aborted ? "Pi SDK execution cancelled" : errorText(error);
        emit({ type: "error", text: failure, status: options.signal.aborted ? "cancelled" : "failed", turnId });
      } finally {
        options.signal.removeEventListener("abort", abort); unsubscribe?.(); session?.dispose();
        while (delivery) await delivery;
        if (eventFailure) { completed = false; failure = `Pi event persistence failed: ${errorText(eventFailure)}`; }
      }
      return { sessionId, output, completed, exitCode: completed ? 0 : 1, events, usage, ...(failure ? { error: failure } : {}) };
    },
  };
}

export const piSdkAdapter = createPiSdkAdapter();
