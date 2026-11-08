import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InvalidBatchPathError, resolveBatchPath } from "../src/safe-path.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("batch artifact paths", () => {
  it("resolves files and directories within the real batch root", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-batch-"));
    temporaryDirectories.push(root);
    await mkdir(path.join(root, "Game-001"));
    await writeFile(path.join(root, "Game-001", "index.html"), "ok");

    const result = await resolveBatchPath(root, "Game-001/index.html");
    expect(result.root).toBe(await realpath(root));
    expect(result.relativePath).toBe("Game-001/index.html");
    expect(result.target).toBe(await realpath(path.join(root, "Game-001", "index.html")));
  });

  it("rejects traversal and symlinks that leave the batch root", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "factory-path-"));
    temporaryDirectories.push(parent);
    const root = path.join(parent, "batch");
    const outside = path.join(parent, "outside");
    await mkdir(root);
    await mkdir(outside);
    await writeFile(path.join(outside, "secret.txt"), "secret");

    await expect(resolveBatchPath(root, "../outside/secret.txt")).rejects.toBeInstanceOf(InvalidBatchPathError);
    await symlink(outside, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    await expect(resolveBatchPath(root, "linked/secret.txt")).rejects.toBeInstanceOf(InvalidBatchPathError);
  });

  it("rejects a batch root that is itself a symlink", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "factory-root-"));
    temporaryDirectories.push(parent);
    const outside = path.join(parent, "outside");
    await mkdir(outside);
    const rootLink = path.join(parent, "batch-link");
    await symlink(outside, rootLink, process.platform === "win32" ? "junction" : "dir");

    await expect(resolveBatchPath(rootLink)).rejects.toBeInstanceOf(InvalidBatchPathError);
  });
});
