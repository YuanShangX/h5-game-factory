import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { cliInheritedEnvironment } from "./config.js";
import { discoverCli, terminateProcessTree } from "./cli/index.js";

/** Run build/audit tools in their workspace using the user's native toolchain. */
export async function runLocalProcess(command: string, args: string[], cwd: string, timeoutMs: number, envOverrides: NodeJS.ProcessEnv = {}): Promise<{ code: number; output: string }> {
  let executable;
  try { executable = await discoverCli({ executable: command }, undefined, cliInheritedEnvironment); }
  catch (error) { return { code: 127, output: String(error) }; }
  const env = { ...cliInheritedEnvironment };
  for (const key of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_IMAGE_MODEL", "ENABLE_GARDEN_IMAGEGEN"]) delete env[key];
  Object.assign(env, envOverrides);
  const secrets = Object.entries(env).filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key) && value && value.length >= 8).map(([, value]) => value!);
  const redact = (text: string) => secrets.reduce((current, secret) => current.split(secret).join("[REDACTED]"), text);
  return new Promise((resolve) => {
    const child = spawn(executable.command, [...executable.prefixArgs, ...args], {
      cwd, env, shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const append = (text: string) => { output = (output + redact(text)).slice(-30_000); };
    const timer = setTimeout(() => { timedOut = true; terminateProcessTree(child); }, timeoutMs);
    const attach = (stream: NodeJS.ReadableStream) => {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      stream.on("data", (chunk: Buffer) => {
        pending += decoder.write(chunk);
        const lastNewline = pending.lastIndexOf("\n");
        if (lastNewline >= 0) { append(pending.slice(0, lastNewline + 1)); pending = pending.slice(lastNewline + 1); }
        if (pending.length > 1_048_576) { append(pending); pending = ""; }
      });
      stream.on("end", () => { pending += decoder.end(); append(pending); });
    };
    attach(child.stdout);
    attach(child.stderr);
    child.on("error", (error) => { clearTimeout(timer); append(`\n${error.message}`); resolve({ code: 127, output }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) append(`\nProcess timed out after ${timeoutMs} ms`);
      resolve({ code: timedOut ? 124 : code ?? 1, output });
    });
  });
}
