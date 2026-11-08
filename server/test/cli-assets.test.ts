import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const database = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), updateMany: vi.fn() }));
vi.mock("../src/db.js", () => ({ prisma: { assetGeneration: database } }));

import { normalizeAssetRequests, validateCliAssets } from "../src/cli-assets.js";

const request = { id: "hero", prompt: "A blue game character with transparent background" };
const entry = { id: request.id, prompt: request.prompt, tool: "image_gen", path: "assets/hero.png" };
let root: string;
let workspace: string;
let otherGame: string;

async function manifest(assets: unknown[] = [entry], provider: unknown = "cli-imagegen") {
  await writeFile(path.join(workspace, "reports", "asset-generation.json"), JSON.stringify({ provider, assets }), "utf8");
}

beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(path.join(os.tmpdir(), "h5-cli-assets-test-"));
  workspace = path.join(root, "Game-001");
  otherGame = path.join(root, "Game-002");
  await Promise.all([
    mkdir(path.join(workspace, "assets"), { recursive: true }),
    mkdir(path.join(workspace, "reports"), { recursive: true }),
    mkdir(path.join(otherGame, "assets"), { recursive: true }),
  ]);
  const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 40, g: 100, b: 220, alpha: 1 } } }).png().toBuffer();
  await Promise.all([
    writeFile(path.join(workspace, "assets", "hero.png"), png),
    writeFile(path.join(otherGame, "assets", "hero.png"), png),
    manifest(),
  ]);
});

afterEach(async () => {
  // Junction targets and game directories are all inside this dedicated test root.
  const resolved = path.resolve(root);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith("h5-cli-assets-test-")) {
    throw new Error("Unexpected asset test cleanup target");
  }
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("CLI asset requests", () => {
  it("normalizes generated IDs and prompts while keeping caller input unchanged", () => {
    const input = [{ prompt: "  Blue character  " }, { id: "level background", prompt: "Forest" }];
    const original = structuredClone(input);
    expect(normalizeAssetRequests(input)).toEqual([
      { id: "asset-1", prompt: "Blue character" },
      { id: "level-background", prompt: "Forest" },
    ]);
    expect(input).toEqual(original);
  });

  it("rejects an empty request list and empty prompts", () => {
    expect(() => normalizeAssetRequests([])).toThrow(/at least one/i);
    expect(() => normalizeAssetRequests([{ id: "hero" }])).toThrow(/prompt.*empty/i);
    expect(() => normalizeAssetRequests([{ id: "hero", prompt: " \t\r\n " }])).toThrow(/prompt.*empty/i);
  });

  it("rejects duplicate IDs including collisions introduced by sanitizing or truncation", () => {
    expect(() => normalizeAssetRequests([request, request])).toThrow(/unique/i);
    expect(() => normalizeAssetRequests([{ id: "hero red", prompt: "One" }, { id: "hero/red", prompt: "Two" }])).toThrow(/unique/i);
    expect(() => normalizeAssetRequests([{ id: "a".repeat(60) + "1", prompt: "One" }, { id: "a".repeat(60) + "2", prompt: "Two" }])).toThrow(/unique/i);
  });
});

describe("CLI asset artifact validation", () => {
  it("accepts a real PNG with matching manifest and labels its origin as CLI reported", async () => {
    const before = await readFile(path.join(workspace, "assets", "hero.png"));
    const assets = await validateCliAssets(workspace, [request]);
    expect(assets).toEqual([{
      assetId: "hero", prompt: request.prompt,
      path: await realpath(path.join(workspace, "assets", "hero.png")),
      provider: "cli-imagegen-reported", status: "generated",
    }]);
    expect(await readFile(path.join(workspace, "assets", "hero.png"))).toEqual(before);
    expect(database.create).not.toHaveBeenCalled();
    expect(database.update).not.toHaveBeenCalled();
  });

  it("rejects a manifest claiming a missing file", async () => {
    await manifest([{ ...entry, path: "assets/missing.png" }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/ENOENT|no such file/i);
  });

  it("rejects missing or duplicate entries for a requested asset", async () => {
    await manifest([]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/missing or duplicated/i);
    await manifest([entry, entry]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/missing or duplicated/i);
  });

  it("rejects a fake SVG even when its name and manifest claim a PNG", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="blue" /></svg>';
    await writeFile(path.join(workspace, "assets", "hero.png"), svg, "utf8");
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/not a supported raster image/i);
  });

  it("rejects a truncated PNG whose metadata is readable but pixels cannot decode", async () => {
    const pngPath = path.join(workspace, "assets", "hero.png");
    const png = await readFile(pngPath);
    const truncated = png.subarray(0, 64);
    // Buffer input verifies the adversarial fixture without retaining a Windows file handle.
    expect(await sharp(truncated).metadata()).toMatchObject({ format: "png", width: 32, height: 32 });
    await writeFile(pngPath, truncated);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow();
  });

  it("rejects forged provenance fields instead of accepting a PASS claim", async () => {
    await manifest([entry], "simulation");
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/provenance/i);
    await manifest([{ ...entry, tool: "handwritten-svg", status: "PASS" }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/invalid image generation record/i);
    await manifest([{ ...entry, prompt: "A different prompt" }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/invalid image generation record/i);
  });

  it("rejects traversal that resolves to another game's valid image", async () => {
    await manifest([{ ...entry, path: "assets/../../Game-002/assets/hero.png" }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/escapes this game's assets/i);
    await manifest([{ ...entry, path: "../Game-002/assets/hero.png" }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/invalid image generation record/i);
  });

  it("rejects absolute paths and backslash traversal in manifest records", async () => {
    await manifest([{ ...entry, path: path.join(otherGame, "assets", "hero.png") }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/invalid image generation record/i);
    await manifest([{ ...entry, path: "assets\\..\\..\\Game-002\\assets\\hero.png" }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/invalid image generation record/i);
  });

  it("rejects a nested directory junction or symlink to another game", async (context) => {
    try {
      await symlink(path.join(otherGame, "assets"), path.join(workspace, "assets", "linked"), process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code || "")) {
        context.skip();
        return;
      }
      throw error;
    }
    await manifest([{ ...entry, path: "assets/linked/hero.png" }]);
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/escapes this game's assets/i);
  });

  it("rejects an assets root replaced by a junction to another game", async (context) => {
    const localAssets = path.join(workspace, "assets");
    await rm(localAssets, { recursive: true, maxRetries: 5, retryDelay: 50 });
    try {
      await symlink(path.join(otherGame, "assets"), localAssets, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code || "")) {
        context.skip();
        return;
      }
      throw error;
    }
    await expect(validateCliAssets(workspace, [request])).rejects.toThrow(/asset directory escapes/i);
  });
});
