import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { resolveBridgeWorkspace, rewriteBridgePrompt, validateBridgeTask } from "../src/cli-bridge/workspace.js";
import { startOwnerWatchdog } from "../src/cli-bridge/watchdog.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
describe("CLI bridge input boundary", () => {
  it("accepts only relative workspace and provider options, rejecting executable injection", () => {
    const task = { taskId: "game-1", executionId: "turn-1", provider: "codex-cli", workspaceRelative: ".staging/Batch-001/Game-001", prompt: "Develop this game", operation: "assets" as const, timeoutMs: 1000 };
    expect(() => validateBridgeTask(task)).not.toThrow();
    for (const workspaceRelative of ["../outside", "C:/outside", "/app/outside", "\\\\server\\share", "game/../outside"]) expect(() => validateBridgeTask({ ...task, workspaceRelative })).toThrow();
    expect(() => validateBridgeTask({ ...task, command: "powershell" } as any)).toThrow(/Unsupported/);
    expect(() => validateBridgeTask({ ...task, cliPath: "malicious.exe" } as any)).toThrow(/Unsupported/);
    expect(() => validateBridgeTask({ ...task, model: "model\n--flag" })).toThrow(/option/);
  });

  it("resolves the shared game directory and rejects symlink escapes", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "bridge-path-")); roots.push(root);
    const batches = path.join(root, "batches");
    const game = path.join(batches, ".staging", "Batch-001", "Game-001");
    const outside = path.join(root, "outside");
    await mkdir(game, { recursive: true }); await mkdir(outside);
    expect(await resolveBridgeWorkspace(batches, ".staging/Batch-001/Game-001")).toBe(game);
    await symlink(outside, path.join(batches, "escape"), process.platform === "win32" ? "junction" : "dir");
    await expect(resolveBridgeWorkspace(batches, "escape")).rejects.toThrow(/escapes/);
    await writeFile(path.join(batches, "file.txt"), "file");
    await expect(resolveBridgeWorkspace(batches, "file.txt")).rejects.toThrow(/directory/);
  });

  it("rewrites only the fixed container source and production mounts", () => {
    expect(rewriteBridgePrompt("Read /app/source/skills and write /app/batches/.staging/game; /etc/passwd", "D:/factory/source", "D:/factory/batches")).toBe("Read D:/factory/source/skills and write D:/factory/batches/.staging/game; /etc/passwd");
  });

  it("terminates an orphaned CLI process after the host exits abruptly", async () => {
    const owner = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { windowsHide: true, stdio: "ignore" });
    const child = spawn(process.execPath, ["-e", "console.log('ready');setInterval(()=>{},1000)"], { windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "ignore"] });
    const stopped = new Promise<void>((resolve) => child.on("exit", () => resolve()));
    const watcher = startOwnerWatchdog(child.pid!, 10_000, owner.pid!);
    try {
      await new Promise<void>((resolve) => child.stdout!.once("data", () => resolve()));
      owner.kill();
      await stopped;
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    } finally { owner.kill(); child.kill(); watcher.kill(); }
  }, 8000);
});
