import { providerDefinition, canonicalProvider } from "./sdk/registry.js";

export type AgentPreferences = { model: string; reasoningEffort: string; cliPath: string };
export type AgentEnvironmentDefaults = AgentPreferences & { runtime: string };
type Settings = Record<string, unknown>;
const fields = { agentModel: "model", agentReasoningEffort: "reasoningEffort", agentCliPath: "cliPath" } as const;
const empty: AgentPreferences = { model: "", reasoningEffort: "", cliPath: "" };
function canonical(value: unknown) { const id = String(value).trim().toLowerCase().replaceAll("_", "-"); return id === "simulated" ? "simulation" : canonicalProvider(id); }
function profilesFrom(values: Settings): Record<string, AgentPreferences> {
  const value = values.agentProviderProfiles;
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value as Record<string, AgentPreferences> } : {};
}

/** Global form fields belong only to the currently selected provider. */
export function selectAgentPreferences(provider: string, values: Settings, defaults: AgentEnvironmentDefaults): AgentPreferences {
  const id = canonical(provider);
  const activeProvider = canonical(values.agentRuntime ?? defaults.runtime);
  const profile = profilesFrom(values)[id];
  const baseline = id === canonical(defaults.runtime) ? defaults : empty;
  const result = { ...empty };
  for (const [setting, field] of Object.entries(fields) as Array<[keyof typeof fields, keyof AgentPreferences]>) {
    const value = id === activeProvider ? values[setting] ?? profile?.[field] ?? baseline[field] : profile?.[field] ?? baseline[field];
    result[field] = typeof value === "string" ? value : "";
  }
  return result;
}

export function validateAgentPreferences(provider: string, preferences: AgentPreferences) {
  for (const value of Object.values(preferences)) {
    if (typeof value !== "string" || value.length > 2048 || /[\r\n\0]/.test(value)) throw new Error("Invalid CLI preference value");
  }
  if (canonical(provider) === "simulation") return;
  providerDefinition(canonical(provider));
  // Capability lists are discovered from the official SDK on the host, never hardcoded here.
  if (preferences.reasoningEffort && !preferences.model) throw new Error("Select a model before overriding reasoning effort");
}

/** Save the outgoing CLI profile and restore the incoming one atomically with the form. */
export function prepareAgentSettingsPatch(current: Settings, updates: Settings, defaults: AgentEnvironmentDefaults): Settings {
  if (!["agentRuntime", ...Object.keys(fields)].some((key) => key in updates)) return { ...updates };
  const previous = canonical(current.agentRuntime ?? defaults.runtime);
  const next = canonical(updates.agentRuntime ?? previous);
  const profiles = profilesFrom(current);
  profiles[previous] = selectAgentPreferences(previous, current, defaults);
  const preferences = selectAgentPreferences(next, { ...current, agentProviderProfiles: profiles }, defaults);
  for (const [key, field] of Object.entries(fields) as Array<[keyof typeof fields, keyof AgentPreferences]>) {
    if (key in updates) preferences[field] = updates[key] as string;
  }
  validateAgentPreferences(next, preferences);
  profiles[next] = preferences;
  return { ...updates, agentRuntime: next, agentModel: preferences.model, agentReasoningEffort: preferences.reasoningEffort, agentCliPath: preferences.cliPath, agentProviderProfiles: profiles };
}

const EFFORT_LADDER = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;

export function resolveStageReasoningEffort(options: {
  stage: string;
  renderMode?: string;
  configuredEffort?: string;
  supportedEfforts?: string[];
  stageTieringEnabled?: boolean;
}): string | undefined {
  const configured = (options.configuredEffort || "").trim();
  if (options.stageTieringEnabled === false) {
    return configured || undefined;
  }

  const isPlanStage = options.stage === "plan" || options.stage === "greybox";
  const targetEffort = isPlanStage
    ? "xhigh"
    : options.stage === "assets"
      ? "low"
      : options.stage === "develop" && options.renderMode === "3d"
        ? "high"
        : "medium";

  const targetRank = EFFORT_LADDER.indexOf(targetEffort);
  const configuredRank = configured ? EFFORT_LADDER.indexOf(configured as (typeof EFFORT_LADDER)[number]) : -1;

  // Planning always targets deep xhigh creativity; other stages cap at min(configured, stageTarget).
  const effectiveCapRank = isPlanStage
    ? targetRank
    : configuredRank >= 0
      ? Math.min(configuredRank, targetRank)
      : targetRank;

  const supported = (options.supportedEfforts || []).map((s) => s.trim()).filter(Boolean);
  if (supported.length === 0) {
    if (isPlanStage && configuredRank >= 0) return "xhigh";
    return configured || undefined;
  }

  // Exact match or highest supported effort <= effectiveCapRank
  let bestCandidate: string | undefined;
  let bestRank = -1;
  let lowestSupported: string | undefined;
  let lowestRank = Number.POSITIVE_INFINITY;

  for (const item of supported) {
    const rank = EFFORT_LADDER.indexOf(item as (typeof EFFORT_LADDER)[number]);
    if (rank < 0) continue;
    if (rank < lowestRank) {
      lowestRank = rank;
      lowestSupported = item;
    }
    if (rank <= effectiveCapRank && rank > bestRank) {
      bestRank = rank;
      bestCandidate = item;
    }
  }

  if (bestCandidate) return bestCandidate;
  if (lowestSupported) return lowestSupported;
  if (configured && supported.includes(configured)) return configured;
  return undefined;
}
