import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyLibraryModelsToPackage, inspectGlbBuffer, scan3dModelLibrary } from "../src/assets-3d-library.js";
import { upsertAssetMapEntries } from "../src/cli-assets.js";
import { inspectTaskWorkspace, resolveTaskPreviewFile } from "../src/task-preview.js";
import { buildFactoryPrompt } from "../src/prompts/factory-prompts.js";
import { normalizeGameSlug, sanitizeDeliverablePackage, scaffoldGameWorkspace } from "../src/scaffold.js";
import { collectCleanGameFiles, createZipBuffer } from "../src/zip-export.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("autonomous dual-layer workspace, 3D library, incremental prompts, and clean export", () => {
  it("generates and inspects valid glTF 2.0 binary (.glb) seed models with animation clips", async () => {
    const libRoot = await mkdtemp(path.join(os.tmpdir(), "factory-3d-lib-"));
    tempDirs.push(libRoot);

    const catalog = await scan3dModelLibrary(libRoot);
    expect(catalog.total).toBeGreaterThanOrEqual(8);

    const runner = catalog.items.find((item) => item.id === "chibi-runner");
    expect(runner).toBeDefined();
    expect(runner?.category).toBe("characters");
    expect(runner?.animations).toEqual(["Idle", "Run", "Jump"]);
    expect(runner?.triangleCount).toBeGreaterThan(0);

    const coin = catalog.items.find((item) => item.id === "gold-coin");
    expect(coin?.animations).toContain("Spin");

    // Verify invalid bytes are rejected cleanly
    expect(inspectGlbBuffer(Buffer.from("not-a-glb")).valid).toBe(false);
  });

  it("scaffolds a clean 3D package isolated from work/ files, registers GLB models, and exports a clean ZIP", async () => {
    const batchesRoot = await mkdtemp(path.join(os.tmpdir(), "factory-dual-slot-"));
    tempDirs.push(batchesRoot);
    const libRoot = await mkdtemp(path.join(os.tmpdir(), "factory-dual-lib-"));
    tempDirs.push(libRoot);

    const slotDir = path.join(batchesRoot, ".staging", "Batch-009", "slot-001");
    const slug = normalizeGameSlug("sky bridge 3d!!", 1);
    expect(slug).toBe("Sky-Bridge-3d");

    const scaffolded = await scaffoldGameWorkspace({
      workspacePath: slotDir,
      gameSlug: slug,
      renderMode: "3d",
      category: "arcade",
      shortDescription: "Build sky bridges and race to the chest!",
    });

    await writeFile(path.join(scaffolded.workDir, "DESIGN.md"), "# Design Doc (stays out of package)", "utf8");
    await writeFile(path.join(scaffolded.logsDir, "review-report.md"), "# External Audit Report", "utf8");
    await writeFile(
      path.join(scaffolded.packageDir, "js", "main.js"),
      `const speed = window.gameConfig.get('difficulty', 1);\nconst safe = window.bridge.viewport.getSafeArea();\nwindow.bridge.storage.set('best', '10');\nconsole.log(speed, safe, window.lib.getAsset('model_chibi-runner'));\n`,
      "utf8",
    );

    const copiedModels = await copyLibraryModelsToPackage(["chibi-runner", "gold-coin"], scaffolded.packageDir, libRoot);
    expect(copiedModels).toHaveLength(2);
    await upsertAssetMapEntries(
      scaffolded.packageDir,
      copiedModels.map((m) => ({
        id: `model_${m.id}`,
        url: m.relativeUrl,
        type: "animation",
        subtype: "glb-model",
        aspect_ratio: "1:1",
        prompt: m.entry.description,
      })),
    );

    // Put an accidental node_modules inside packageDir and ensure sanitizeDeliverablePackage strips it
    await mkdir(path.join(scaffolded.packageDir, "node_modules", "leftover"), { recursive: true });
    await sanitizeDeliverablePackage(scaffolded.packageDir, slug);
    expect(await stat(path.join(scaffolded.packageDir, "node_modules")).then(() => true, () => false)).toBe(false);

    // Verify preview and snapshot separate package files from work reports
    const taskCtx = { id: "task_901", gameNumber: 1, gameSlug: slug, workspacePath: slotDir, batch: { code: "Batch-009" } };
    const snap = await inspectTaskWorkspace(batchesRoot, taskCtx);
    expect(snap.isolatedPackage).toBe(true);
    expect(snap.gameSlug).toBe("Sky-Bridge-3d");
    expect(snap.hasPlayableIndex).toBe(true);
    expect(snap.modelAssets.map((m) => m.path)).toContain("assets/models/chibi-runner.glb");
    expect(snap.reports.map((r) => r.name)).toContain("DESIGN.md");
    expect(snap.reports.map((r) => r.name)).toContain("review-report.md");

    const workReportResolved = await resolveTaskPreviewFile(batchesRoot, taskCtx, "_work/work/DESIGN.md");
    expect(workReportResolved?.filePath).toBe(path.join(scaffolded.workDir, "DESIGN.md"));

    // Verify clean ZIP export contains Sky-Bridge-3d/index.html and excludes DESIGN.md / review-report.md
    const zipEntries = await collectCleanGameFiles(scaffolded.packageDir, slug);
    expect(zipEntries.some((e) => e.zipPath === "Sky-Bridge-3d/index.html")).toBe(true);
    expect(zipEntries.some((e) => e.zipPath === "Sky-Bridge-3d/assets/models/chibi-runner.glb")).toBe(true);
    expect(zipEntries.some((e) => e.zipPath.includes("DESIGN.md") || e.zipPath.includes("review-report.md"))).toBe(false);

    const zipBuf = createZipBuffer(zipEntries);
    expect(zipBuf.readUInt32LE(0)).toBe(0x04034b50);
  });

  it("emits full charter only on initial session turn and concise delta on resumed turns", async () => {
    const baseTask = {
      taskId: "t1",
      ideaId: "101",
      idea: "3D sky bridge runner with coins",
      styleIndex: 3,
      workspace: "/tmp/slot-001",
      gameSlug: "Sky-Runner",
      renderMode: "3d" as const,
      stage: "plan" as const,
    };

    const initialPlanPrompt = await buildFactoryPrompt({ ...baseTask, sessionId: "pending-new" });
    expect(initialPlanPrompt).toContain("Fun-First Game Engineering Charter");
    expect(initialPlanPrompt).toContain("Semi-Realistic Polished Mobile 3D");
    expect(initialPlanPrompt).toContain("chibi-runner");

    const resumedDevPrompt = await buildFactoryPrompt({
      ...baseTask,
      stage: "develop",
      sessionId: "real-bound-session-001",
    });
    expect(resumedDevPrompt).not.toContain("Fun-First Game Engineering Charter");
    expect(resumedDevPrompt).toContain("package/Sky-Runner/");
    expect(resumedDevPrompt.length).toBeLessThan(initialPlanPrompt.length / 2);

    const resumedChatPrompt = await buildFactoryPrompt(
      { ...baseTask, stage: "develop", sessionId: "real-bound-session-001" },
      "Make the jump arc 15% higher",
    );
    expect(resumedChatPrompt).not.toContain("Fun-First Game Engineering Charter");
    expect(resumedChatPrompt).toContain("Make the jump arc 15% higher");
  });
});
