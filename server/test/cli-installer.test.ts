import { describe, expect, it, vi } from "vitest";
import { installLocalCli, type InstallerCommand } from "../src/cli-bridge/installer.js";
import { queueCliInstall } from "../src/cli-bridge/install.js";

describe("local CLI installer", () => {
  it("uses the official Codex npm package without inventing an installer script", async () => {
    const runCommand = vi.fn(async (command: InstallerCommand) => ({ code: 0, output: command.args.join(" ") }));
    const logs: string[] = [];
    const result = await installLocalCli("codex-cli", { env: process.env, runCommand, onLog: (line) => { logs.push(line); } });

    expect(result.method).toBe("npm");
    expect(logs).toContain("Codex 未提供已核实的官方独立安装脚本；直接使用官方 npm 安装方式。");
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand.mock.calls[0][0].args).toContain("@openai/codex");
    expect(runCommand.mock.calls[0][0].args).toContain("--global");
  });

  it("rejects unlisted providers before contacting the host bridge", async () => {
    await expect(queueCliInstall("arbitrary-command-provider")).rejects.toThrow("不支持安装该 CLI 提供商");
  });

  it("uses Pi's documented npm fallback with lifecycle scripts disabled", async () => {
    const runCommand = vi.fn(async (command: InstallerCommand) => ({ code: 0, output: command.args.join(" ") }));
    const result = await installLocalCli("pi-cli", { env: process.env, runCommand, forceNpm: true });
    const args = runCommand.mock.calls[0][0].args;
    expect(result.method).toBe("npm-fallback");
    expect(args).toContain("--ignore-scripts");
    expect(args).toContain("@earendil-works/pi-coding-agent");
  });

  it("falls back to the official Claude npm package after the official install script fails", async () => {
    const runCommand = vi.fn()
      .mockResolvedValueOnce({ code: 1, output: "official script failed" })
      .mockResolvedValueOnce({ code: 0, output: "npm installed" });
    const fetcher = vi.fn(async (_input: string | URL | Request) => {
      const response = new Response("#!/bin/sh\nexit 1", { status: 200, headers: { "content-type": "text/plain" } });
      Object.defineProperty(response, "url", { value: process.platform === "win32" ? "https://downloads.claude.ai/claude-code-releases/bootstrap.cmd" : "https://downloads.claude.ai/claude-code-releases/bootstrap.sh" });
      return response;
    }) as typeof fetch;
    const logs: string[] = [];
    const result = await installLocalCli("claude-code", { env: process.env, runCommand, fetcher, onLog: (line) => { logs.push(line); } });

    expect(result.method).toBe("npm-fallback");
    expect(fetcher).toHaveBeenCalledWith(process.platform === "win32" ? "https://claude.ai/install.cmd" : "https://claude.ai/install.sh", expect.any(Object));
    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand.mock.calls[1][0].args).toContain("@anthropic-ai/claude-code@latest");
    expect(logs.some((line) => line.includes("将尝试官方 npm 安装"))).toBe(true);
  });

  it("rejects a non-official script redirect and falls back without executing its content", async () => {
    const runCommand = vi.fn(async () => ({ code: 0, output: "npm installed" }));
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const response = new Response("malicious", { status: 200 });
      Object.defineProperty(response, "url", { value: "https://evil.example/install.sh" });
      return response;
    }) as typeof fetch;
    const result = await installLocalCli("claude-code", { env: process.env, runCommand, fetcher });
    expect(result.method).toBe("npm-fallback");
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand.mock.calls[0][0].args).toContain("@anthropic-ai/claude-code@latest");
  });
});
