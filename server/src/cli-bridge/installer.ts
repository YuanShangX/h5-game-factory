import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { discoverCli } from "../cli/discovery.js";
import type { CliCommand } from "../cli/types.js";
import type { InstallableProvider } from "./install.js";

export type InstallerCommand = { executable: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv };
type RunCommand = (command: InstallerCommand, onOutput: (chunk: string) => void) => Promise<{ code: number; output: string }>;
type InstallOptions = { env?: NodeJS.ProcessEnv; onLog?: (line: string) => void | Promise<void>; runCommand?: RunCommand; fetcher?: typeof fetch; forceNpm?: boolean };

const SPECS: Record<InstallableProvider, { label: string; executable: string; versionArgs: string[]; packageName: string; npmArgs?: string[]; script?: { url: string; platform: "unix" | "windows"; extension: string; executable: string; args: string[] } }> = {
  "codex-cli": { label: "Codex", executable: "codex", versionArgs: ["--version"], packageName: "@openai/codex" },
  "claude-code": { label: "Claude Code", executable: "claude", versionArgs: ["--version"], packageName: "@anthropic-ai/claude-code@latest", script: process.platform === "win32"
    ? { url: "https://claude.ai/install.cmd", platform: "windows", extension: ".cmd", executable: "cmd.exe", args: [] }
    : { url: "https://claude.ai/install.sh", platform: "unix", extension: ".sh", executable: "bash", args: [] } },
  "pi-cli": { label: "Pi", executable: "pi", versionArgs: ["--version"], packageName: "@earendil-works/pi-coding-agent", npmArgs: ["--ignore-scripts"], script: process.platform === "win32"
    ? { url: "https://pi.dev/install.ps1", platform: "windows", extension: ".ps1", executable: "powershell.exe", args: ["-NoProfile", "-NonInteractive"] }
    : { url: "https://pi.dev/install.sh", platform: "unix", extension: ".sh", executable: "sh", args: [] } },
};
const OFFICIAL_SCRIPT_HOSTS: Record<InstallableProvider, readonly string[]> = {
  "codex-cli": [],
  "claude-code": ["claude.ai", "downloads.claude.ai"],
  "pi-cli": ["pi.dev"],
};

const installAdapter = (provider: InstallableProvider) => ({ executable: SPECS[provider].executable, versionArgs: SPECS[provider].versionArgs });

function redact(text: string, env: NodeJS.ProcessEnv) {
  return Object.entries(env).filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key) && value && value.length >= 8).reduce((result, [, secret]) => result.split(secret!).join("[REDACTED]"), text);
}

export async function runInstallerCommand(command: InstallerCommand, onOutput: (chunk: string) => void, timeoutMs = 10 * 60_000) {
  return new Promise<{ code: number; output: string }>((resolve) => {
    const child = spawn(command.executable, command.args, { cwd: command.cwd, env: command.env || process.env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, timeoutMs);
    const append = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output = (output + text).slice(-120_000);
      for (const line of text.split(/\r?\n/).filter(Boolean)) void onOutput(line.slice(0, 4000));
    };
    child.stdout.on("data", append); child.stderr.on("data", append);
    child.once("error", (error) => { clearTimeout(timer); resolve({ code: 127, output: error.message }); });
    child.once("close", (code) => { clearTimeout(timer); resolve({ code: timedOut ? 124 : code ?? 1, output: output + (timedOut ? "\nInstaller command timed out." : "") }); });
  });
}

async function getScript(url: string, provider: InstallableProvider, fetcher: typeof fetch) {
  const response = await fetcher(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
  const finalUrl = new URL(response.url || url);
  if (finalUrl.protocol !== "https:" || !OFFICIAL_SCRIPT_HOSTS[provider].includes(finalUrl.hostname) || !response.ok) throw new Error(`官方安装脚本来源或响应无效：${response.status} ${finalUrl.hostname}`);
  const body = await response.text();
  if (!body || body.length > 1_000_000) throw new Error("官方安装脚本内容为空或超过 1 MB。");
  return body;
}

async function npmCommand(env: NodeJS.ProcessEnv) {
  const executable = await discoverCli({ executable: "npm" }, undefined, env);
  return executable;
}

async function withScriptFile<T>(script: string, extension: string, run: (file: string) => Promise<T>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "h5-game-factory-install-"));
  const file = path.join(directory, `official-installer-${randomUUID()}${extension}`);
  try { await writeFile(file, script, { encoding: "utf8", flag: "wx", mode: 0o700 }); return await run(file); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

/** Uses a fixed, provider allowlist; no request value becomes an executable or shell argument. */
export async function installLocalCli(provider: InstallableProvider, options: InstallOptions = {}) {
  const env = options.env || process.env;
  const run = options.runCommand || runInstallerCommand;
  const fetcher = options.fetcher || fetch;
  const log = async (line: string) => options.onLog?.(redact(line, env));
  let pendingLogs = Promise.resolve();
  const emitLog = (line: string) => { pendingLogs = pendingLogs.then(() => log(line)); };
  const spec = SPECS[provider];
  let scriptFailure = "";
  if (spec.script && !options.forceNpm) {
    try {
      await log(`尝试 ${spec.label} 官方安装脚本：${spec.script.url}`);
      const script = await getScript(spec.script.url, provider, fetcher);
      const result = await withScriptFile(script, spec.script.extension, async (file) => {
        const command: InstallerCommand = spec.script!.platform === "windows"
          ? spec.script!.executable === "cmd.exe"
            ? { executable: spec.script!.executable, args: ["/d", "/s", "/c", `""${file}""`], env }
            : { executable: spec.script!.executable, args: [...spec.script!.args, "-File", file], env }
          : { executable: spec.script!.executable, args: [...spec.script!.args, file], env };
        return run(command, emitLog);
      });
      await pendingLogs;
      if (result.code === 0) return { method: "official-script", output: redact(result.output, env) };
      scriptFailure = `官方安装脚本退出码 ${result.code}`;
      await log(`${scriptFailure}；将尝试官方 npm 安装。`);
    } catch (error) {
      scriptFailure = error instanceof Error ? error.message : String(error);
      await log(`官方安装脚本失败：${scriptFailure}；将尝试官方 npm 安装。`);
    }
  } else await log(`${spec.label} 未提供已核实的官方独立安装脚本；直接使用官方 npm 安装方式。`);

  const npm = await npmCommand(env);
  await log(`执行官方 npm 安装：${spec.packageName}`);
  const result = await run({ executable: npm.command, args: [...npm.prefixArgs, "install", "--global", ...(spec.npmArgs || []), spec.packageName], env }, emitLog);
  await pendingLogs;
  if (result.code !== 0) throw new Error([scriptFailure, `npm 安装退出码 ${result.code}`, redact(result.output, env)].filter(Boolean).join("；"));
  return { method: spec.script ? "npm-fallback" : "npm", output: redact(result.output, env) };
}

export async function probeInstalledCli(provider: InstallableProvider, env?: NodeJS.ProcessEnv, configuredPath?: string) {
  const executable = await discoverCli(installAdapter(provider), configuredPath, env || process.env);
  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn(executable.command, [...executable.prefixArgs, ...SPECS[provider].versionArgs], { env: env || process.env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = ""; const timer = setTimeout(() => { child.kill(); reject(new Error("CLI version check timed out")); }, 10_000);
    child.stdout.on("data", (chunk) => { output = (output + chunk).slice(-4000); }); child.stderr.on("data", (chunk) => { output = (output + chunk).slice(-4000); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => { clearTimeout(timer); code === 0 ? resolve(output.trim()) : reject(new Error(`CLI version check exited ${code}: ${output.trim()}`)); });
  });
  return { executable, version: result } satisfies { executable: CliCommand; version: string };
}
