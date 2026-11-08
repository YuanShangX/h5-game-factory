import { spawn } from "node:child_process";
import { access, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { CliAdapter, CliCommand } from "./types.js";

export async function resolveCliFile(file: string): Promise<CliCommand> {
  const absolute = await realpath(file);
  if (/\.(mjs|cjs|js)$/i.test(absolute)) return { command: process.execPath, prefixArgs: [absolute], source: absolute };
  if (/\.(ps1|cmd|bat)$/i.test(absolute)) {
    // Resolve npm's static node entrypoint; never execute a shell or arbitrary shim text.
    const shim = await readFile(absolute, "utf8");
    const roots = "(?:\\$basedir|\\$PSScriptRoot|%dp0%|%~dp0)";
    // npm's own launchers contain npm-prefix.js before npm-cli.js. Select the
    // actual command entrypoint, never the prefix helper or shell expansion.
    const npmMatch = /^(npm|npx)\.(cmd|ps1|bat)$/i.test(path.basename(absolute))
      ? shim.match(new RegExp(roots + "[\\\\/](node_modules[\\\\/]npm[\\\\/]bin[\\\\/]" + path.basename(absolute).split(".")[0] + "-cli\\.js)", "i"))
      : null;
    const match = npmMatch || shim.match(new RegExp(roots + "[\\\\/](node_modules[\\\\/][^\"'\\r\\n]+?\\.(?:mjs|cjs|js))", "i"));
    if (!match) throw new Error(`Cannot safely resolve CLI shim ${absolute}; configure the executable or JavaScript entrypoint directly`);
    const relative = match[1].replace(/[\\/]/g, path.sep);
    const target = path.resolve(path.dirname(absolute), relative);
    const root = path.resolve(path.dirname(absolute), "node_modules");
    if (!target.startsWith(root + path.sep)) throw new Error("CLI shim entrypoint escapes its package directory");
    await access(target);
    const localNode = path.join(path.dirname(absolute), process.platform === "win32" ? "node.exe" : "node");
    const command = await access(localNode).then(() => localNode, () => process.execPath);
    return { command, prefixArgs: [target], source: absolute };
  }
  return { command: absolute, prefixArgs: [], source: absolute };
}

export async function discoverCli(adapter: Pick<CliAdapter, "executable">, configuredPath?: string, environment: NodeJS.ProcessEnv = process.env): Promise<CliCommand> {
  const requested = configuredPath?.trim() || adapter.executable;
  if (path.isAbsolute(requested) || /[\\/]/.test(requested)) return resolveCliFile(requested);
  if (!/^[\w.-]+$/.test(requested)) throw new Error("CLI path must be a binary name or a file path, not a shell command");
  const suffixes = process.platform === "win32" && !path.extname(requested) ? [".exe", ".cmd", ".ps1", ""] : [""];
  const searchPath = environment.PATH || environment.Path || "";
  let lastError: Error | undefined;
  for (const directory of searchPath.split(path.delimiter).filter(Boolean)) {
    const clean = directory.replace(/^"|"$/g, "");
    // npm prepends project dependencies while running scripts. The factory must use
    // the user's installed CLI, never an npm workspace dependency or npx download.
    if (/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(clean)) continue;
    for (const suffix of suffixes) {
      const file = path.resolve(clean, requested + suffix);
      if (!await access(file).then(() => true, () => false)) continue;
      try { return await resolveCliFile(file); }
      catch (error) { lastError = error as Error; }
    }
  }
  throw lastError || new Error(`Local CLI not found on PATH: ${requested}`);
}

export async function probeCli(adapter: CliAdapter, configuredPath?: string, environment: NodeJS.ProcessEnv = process.env) {
  try {
    const command = await discoverCli(adapter, configuredPath, environment);
    const version = await new Promise<string>((resolve, reject) => {
      const child = spawn(command.command, [...command.prefixArgs, ...adapter.versionArgs], { env: environment, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      const timer = setTimeout(() => { child.kill(); reject(new Error("CLI version probe timed out")); }, 5000);
      child.stdout.on("data", (chunk) => { output = (output + chunk.toString()).slice(-4000); });
      child.stderr.on("data", (chunk) => { output = (output + chunk.toString()).slice(-4000); });
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(output.trim()) : reject(new Error(`CLI version check exited ${code}: ${output.trim()}`)); });
    });
    return { available: true as const, command, version };
  } catch (error) {
    return { available: false as const, reason: (error as Error).message };
  }
}
