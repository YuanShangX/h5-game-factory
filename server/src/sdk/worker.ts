import { getSdkAdapter } from "./registry.js";
import type { SdkExecuteOptions } from "./types.js";

const controller = new AbortController();
const send = (value: unknown) => new Promise<void>((resolve, reject) => {
  if (!process.send) return reject(new Error("SDK worker requires IPC"));
  process.send(value as object, (error) => error ? reject(error) : resolve());
});
let started = false;
process.on("disconnect", () => { controller.abort(); process.exit(0); });
process.on("message", (message: any) => {
  if (message.kind === "abort") { controller.abort(); return; }
  if (started || message.kind !== "start") return;
  started = true;
  void (async () => {
    const adapter = await getSdkAdapter(message.provider);
    if (message.operation === "probe") {
      await send({ kind: "result", value: await adapter.probe({ executablePath: message.options.executablePath, env: process.env }) });
      return;
    }
    const options: SdkExecuteOptions = {
      ...message.options, env: process.env, signal: controller.signal,
      onSessionId: (id) => send({ kind: "session", id }),
      onEvent: (event) => send({ kind: "event", event }),
    };
    await send({ kind: "result", value: await adapter.execute(options) });
  })().catch(async (error) => { await send({ kind: "error", error: error instanceof Error ? error.message : String(error) }).catch(() => undefined); });
});
