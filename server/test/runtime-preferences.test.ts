import { describe, expect, it } from "vitest";
import {
  prepareAgentSettingsPatch,
  resolveStageReasoningEffort,
  selectAgentPreferences,
  validateAgentPreferences,
} from "../src/runtime-preferences.js";

const defaults = { runtime: "codex-cli", model: "env-gpt", reasoningEffort: "high", cliPath: "C:/user/codex.exe" };

describe("provider-specific runtime preferences", () => {
  it("keeps a pinned Codex session on its own model, effort and executable after switching providers", () => {
    const current = { agentRuntime: "codex-cli", agentModel: "saved-gpt", agentReasoningEffort: "xhigh", agentCliPath: "C:/original/codex.exe" };
    const patch = prepareAgentSettingsPatch(current, { agentRuntime: "claude-code", agentModel: "another-model", agentReasoningEffort: "deep", agentCliPath: "C:/other/cli.exe" }, defaults);
    const switched = { ...current, ...patch };
    expect(selectAgentPreferences("codex-cli", switched, defaults)).toEqual({ model: "saved-gpt", reasoningEffort: "xhigh", cliPath: "C:/original/codex.exe" });
    expect(selectAgentPreferences("claude-code", switched, defaults)).toEqual({ model: "another-model", reasoningEffort: "deep", cliPath: "C:/other/cli.exe" });
    const restored = prepareAgentSettingsPatch(switched, { agentRuntime: "codex-cli" }, defaults);
    expect(restored).toMatchObject({ agentModel: "saved-gpt", agentReasoningEffort: "xhigh", agentCliPath: "C:/original/codex.exe" });
  });

  it("never applies one provider's environment defaults to another provider", () => {
    const switched = prepareAgentSettingsPatch({}, { agentRuntime: "claude-code" }, defaults);
    expect(switched).toMatchObject({ agentModel: "", agentReasoningEffort: "", agentCliPath: "" });
    expect(selectAgentPreferences("claude-code", {}, defaults)).toEqual({ model: "", reasoningEffort: "", cliPath: "" });
  });

  it("allows an explicit empty value to inherit the local CLI settings", () => {
    const patch = prepareAgentSettingsPatch({}, { agentModel: "", agentReasoningEffort: "", agentCliPath: "" }, defaults);
    expect(selectAgentPreferences("codex-cli", patch, defaults)).toEqual({ model: "", reasoningEffort: "", cliPath: "" });
  });

  it("does not hardcode SDK reasoning lists and requires a model for overrides", () => {
    expect(() => validateAgentPreferences("claude-code", { model: "another", reasoningEffort: "deep", cliPath: "" })).not.toThrow();
    expect(() => validateAgentPreferences("codex-cli", { model: "", reasoningEffort: "high", cliPath: "" })).toThrow(/Select a model/);
    expect(() => validateAgentPreferences("missing-cli", { model: "", reasoningEffort: "", cliPath: "" })).toThrow(/adapter/);
    const current = { agentRuntime: "codex-cli", agentProviderProfiles: { "codex-cli": { model: "gpt", reasoningEffort: "high", cliPath: "" } } };
    const before = JSON.stringify(current);
    expect(() => prepareAgentSettingsPatch(current, { agentRuntime: "claude-code", agentReasoningEffort: "high" }, defaults)).toThrow(/Select a model/);
    expect(JSON.stringify(current)).toBe(before);
  });

  it("leaves unrelated updates alone and rejects malformed CLI values", () => {
    expect(prepareAgentSettingsPatch({}, { batchSize: 20 }, defaults)).toEqual({ batchSize: 20 });
    expect(() => prepareAgentSettingsPatch({}, { agentModel: "model\n--bad" }, defaults)).toThrow(/Invalid CLI/);
  });

  it("tiers reasoning effort by stage against supported model efforts unless user locks max effort", () => {
    const lunaEfforts = ["low", "medium", "high", "xhigh"];
    expect(resolveStageReasoningEffort({ stage: "plan", configuredEffort: "xhigh", supportedEfforts: lunaEfforts })).toBe("xhigh");
    expect(resolveStageReasoningEffort({ stage: "plan", configuredEffort: "medium", supportedEfforts: lunaEfforts })).toBe("xhigh");
    expect(resolveStageReasoningEffort({ stage: "plan", configuredEffort: "", supportedEfforts: ["low", "medium", "high"] })).toBe("high");
    expect(resolveStageReasoningEffort({ stage: "assets", configuredEffort: "xhigh", supportedEfforts: lunaEfforts })).toBe("low");
    expect(resolveStageReasoningEffort({ stage: "develop", renderMode: "2d", configuredEffort: "xhigh", supportedEfforts: lunaEfforts })).toBe("medium");
    expect(resolveStageReasoningEffort({ stage: "develop", renderMode: "3d", configuredEffort: "xhigh", supportedEfforts: lunaEfforts })).toBe("high");
    expect(resolveStageReasoningEffort({ stage: "repair", configuredEffort: "xhigh", supportedEfforts: lunaEfforts })).toBe("medium");
    expect(resolveStageReasoningEffort({ stage: "develop", configuredEffort: "low", supportedEfforts: lunaEfforts })).toBe("low");
    expect(
      resolveStageReasoningEffort({
        stage: "develop",
        configuredEffort: "xhigh",
        supportedEfforts: lunaEfforts,
        stageTieringEnabled: false,
      }),
    ).toBe("xhigh");
  });
});
