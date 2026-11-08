import type { SdkAdapter } from "./types.js";

export const providerDefinitions = [
  { id: "codex-cli", label: "Codex", sdkPackage: "@openai/codex-sdk", implemented: true },
  { id: "claude-code", label: "Claude Code", sdkPackage: "@anthropic-ai/claude-agent-sdk", implemented: true },
  { id: "pi-cli", label: "Pi", sdkPackage: "@earendil-works/pi-coding-agent", implemented: true },
];
export function canonicalProvider(id: string) { return id === "claude-code-cli" ? "claude-code" : id; }
export function providerDefinition(id: string) {
  const found = providerDefinitions.find((item) => item.id === canonicalProvider(id));
  if (!found) throw new Error(`Official SDK adapter is not installed: ${id}`);
  return found;
}
// Lazy imports keep SDKs and agent credentials out of the Docker API/worker path.
export async function getSdkAdapter(id: string): Promise<SdkAdapter> {
  switch (canonicalProvider(id)) {
    case "codex-cli": return (await import("./codex.js")).codexSdkAdapter;
    case "claude-code": return (await import("./claude.js")).claudeSdkAdapter;
    case "pi-cli": return (await import("./pi.js")).piSdkAdapter;
    default: throw new Error(`Official SDK adapter is not installed: ${id}`);
  }
}
