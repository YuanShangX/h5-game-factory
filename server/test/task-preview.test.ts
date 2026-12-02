import express from "express";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  InvalidBatchPathError,
  inspectTaskWorkspace,
  locateTaskWorkspace,
  resolveTaskPreviewFile,
  summarizeTaskVisuals,
} from "../src/task-preview.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("task workspace preview helpers", () => {
  it("locates staging or archived workspaces across host/container path styles", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-preview-"));
    tempDirs.push(root);
    const stagingGame = path.join(root, ".staging", "Batch-001", "Game-003");
    await mkdir(path.join(stagingGame, "assets"), { recursive: true });
    await mkdir(path.join(stagingGame, "cover"), { recursive: true });
    await mkdir(path.join(stagingGame, "reports"), { recursive: true });
    await writeFile(path.join(stagingGame, "index.html"), "<!doctype html><title>Demo</title>");
    await writeFile(path.join(stagingGame, "manifest.json"), JSON.stringify({ name: "Cloud Jump", orientation: "portrait" }));
    await writeFile(path.join(stagingGame, "icon.png"), "png-bytes");
    await writeFile(path.join(stagingGame, "cover", "poster.jpg"), "jpg-bytes");
    await writeFile(path.join(stagingGame, "assets", "hero.png"), "hero-bytes");
    await writeFile(path.join(stagingGame, "reports", "build-report.md"), "# Build passed");

    // Simulate a DB record whose workspacePath was recorded inside Linux container (/app/batches/...)
    const task = {
      id: "task_003",
      gameNumber: 3,
      workspacePath: "/app/batches/.staging/Batch-001/Game-003",
      batch: { code: "Batch-001" },
    };

    const located = await locateTaskWorkspace(root, task);
    expect(located?.location).toBe("staging");

    const summary = await summarizeTaskVisuals(root, task);
    expect(summary).toEqual({
      workspaceExists: true,
      hasPlayableIndex: true,
      posterUrl: "/api/tasks/task_003/preview/cover/poster.jpg",
      iconUrl: "/api/tasks/task_003/preview/icon.png",
    });

    const snapshot = await inspectTaskWorkspace(root, task, [
      {
        id: "asset_rec_1",
        assetId: "hero",
        prompt: "Cute cloud jumper hero sprite",
        status: "generated",
        provider: "codex-imagegen",
        outputPath: "/app/batches/.staging/Batch-001/Game-003/assets/hero.png",
        error: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    expect(snapshot.exists).toBe(true);
    expect(snapshot.hasPlayableIndex).toBe(true);
    expect(snapshot.previewUrl).toBe("/api/tasks/task_003/preview/index.html");
    expect(snapshot.manifest).toEqual({ name: "Cloud Jump", orientation: "portrait" });
    expect(snapshot.reports.map((r) => r.path)).toContain("reports/build-report.md");

    const heroAsset = snapshot.visualAssets.find((item) => item.assetId === "hero");
    expect(heroAsset?.canRegenerate).toBe(true);
    expect(heroAsset?.url).toBe("/api/tasks/task_003/preview/assets/hero.png");
  });

  it("rejects directory traversal and symlink escapes", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "factory-escape-"));
    tempDirs.push(parent);
    const root = path.join(parent, "batches");
    const outside = path.join(parent, "outside");
    const gameDir = path.join(root, "Batch-002", "Game-001");
    await mkdir(gameDir, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "secret.txt"), "top-secret");

    const task = { id: "task_sec", gameNumber: 1, batch: { code: "Batch-002" } };
    await expect(resolveTaskPreviewFile(root, task, "../../outside/secret.txt")).rejects.toBeInstanceOf(InvalidBatchPathError);

    await symlink(outside, path.join(gameDir, "escape-link"), process.platform === "win32" ? "junction" : "dir");
    await expect(resolveTaskPreviewFile(root, task, "escape-link/secret.txt")).rejects.toBeInstanceOf(InvalidBatchPathError);
  });

  it("serves nested preview assets inside .staging cleanly with dotfiles: deny", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-express-"));
    tempDirs.push(root);
    const gameDir = path.join(root, ".staging", "Batch-001", "slot-001", "package", "Demo-Game");
    await mkdir(path.join(gameDir, "js"), { recursive: true });
    await writeFile(path.join(gameDir, "index.html"), "<h1>Playable</h1>");
    await writeFile(path.join(gameDir, "js", "main.js"), "console.log('ready');");
    await writeFile(path.join(gameDir, ".env"), "SECRET=1");

    const app = express();
    app.use("/api/tasks/:id/preview", async (req, res) => {
      const rawSubPath = req.path.replace(/^\/+/, "");
      if (!rawSubPath && !req.originalUrl.split("?")[0]!.endsWith("/")) {
        return res.redirect(302, `/api/tasks/${encodeURIComponent(req.params.id)}/preview/index.html`);
      }
      const resolved = await resolveTaskPreviewFile(root, { id: req.params.id, gameNumber: 1, batch: { code: "Batch-001" } }, rawSubPath || "index.html");
      if (!resolved) return res.status(404).end();
      res.sendFile(resolved.sendPath, { root: resolved.rootDir, dotfiles: "deny" }, (err) => {
        if (err && !res.headersSent) res.status(404).end();
      });
    });

    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const redirectRes = await fetch(`http://127.0.0.1:${port}/api/tasks/t1/preview`, { redirect: "manual" });
      expect(redirectRes.status).toBe(302);
      expect(redirectRes.headers.get("location")).toBe("/api/tasks/t1/preview/index.html");

      const htmlRes = await fetch(`http://127.0.0.1:${port}/api/tasks/t1/preview/index.html`);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain("Playable");

      const jsRes = await fetch(`http://127.0.0.1:${port}/api/tasks/t1/preview/js/main.js`);
      expect(jsRes.status).toBe(200);
      expect(await jsRes.text()).toContain("ready");

      const dotfileRes = await fetch(`http://127.0.0.1:${port}/api/tasks/t1/preview/.env`);
      expect(dotfileRes.status).toBe(404);
    } finally {
      server.close();
    }
  });
});
