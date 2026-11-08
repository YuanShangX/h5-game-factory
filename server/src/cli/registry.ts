import { codexAdapter } from "./codex.js";
import type { CliAdapter } from "./types.js";

const adapters = new Map<string, CliAdapter>([[codexAdapter.id, codexAdapter]]);

export function registerCliAdapter(adapter: CliAdapter) {
  if (!/^[a-z][a-z0-9-]*$/.test(adapter.id)) throw new Error("Invalid CLI adapter id");
  if (adapters.has(adapter.id)) throw new Error(`CLI adapter already registered: ${adapter.id}`);
  adapters.set(adapter.id, adapter);
}
export function getCliAdapter(id: string): CliAdapter {
  const adapter = adapters.get(id);
  if (!adapter) throw new Error(`CLI adapter is not installed: ${id}`);
  return adapter;
}
export function listCliAdapters() { return [...adapters.values()]; }
