import { config, cliInheritedEnvironment } from "./config.js";
import { getBridgeStatus } from "./cli-bridge/client.js";
import { providerDefinitions, canonicalProvider } from "./sdk/registry.js";
import { probeSdk } from "./sdk/runner.js";
import type { AgentModel } from "./sdk/types.js";

export async function getAgentCatalogs() {
  if (config.agentExecutionMode !== "host-bridge") {
    const providers = [];
    for (const provider of providerDefinitions) {
      try { providers.push(await probeSdk(provider.id, undefined, cliInheritedEnvironment)); }
      catch (error) { providers.push({ ...provider, available: false, models: [], reason: String(error) }); }
    }
    return { providers };
  }
  const bridge = await getBridgeStatus();
  return { providers: providerDefinitions.map((definition) => {
    const status = bridge.host?.providers.find((item) => item.id === definition.id);
    return { ...definition, ...status, available: Boolean(bridge.available && status?.available),
      models: status?.models || [], reason: bridge.available ? status?.reason : bridge.reason,
      catalogError: status?.catalogError || (!status?.models?.length ? "未读取到模型目录；请检查本机 SDK Runner 后重启刷新。" : undefined) };
  }) };
}

export async function validateCatalogSelection(provider: string, model?: string, effort?: string) {
  if (provider === "simulation") return;
  if (effort && !model) throw new Error("指定推理强度前请先选择模型。");
  if (!model) return;
  const catalog = (await getAgentCatalogs()).providers.find((item) => item.id === canonicalProvider(provider));
  const selected = catalog?.models.find((item: AgentModel) => item.id === model);
  if (!selected) throw new Error("模型不在当前 SDK 目录中，请刷新目录后重新选择。");
  if (effort && !selected.reasoningEfforts.some((item: { id: string }) => item.id === effort)) throw new Error("该模型不支持所选推理强度。");
}
