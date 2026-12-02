import { lstat, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { InvalidBatchPathError, resolveBatchPath } from "./safe-path.js";

export type TaskPathContext = {
  id: string;
  gameNumber: number;
  gameSlug?: string | null;
  packagePath?: string | null;
  workspacePath?: string | null;
  artifactPath?: string | null;
  batch?: { code?: string | null } | null;
};

export type AssetGenerationRow = {
  id: string;
  assetId: string;
  prompt: string;
  status: string;
  provider: string;
  outputPath: string | null;
  error: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

export type WorkspaceFileEntry = {
  path: string;
  name: string;
  size: number;
  updatedAt: string;
  category: "image" | "audio" | "model" | "code" | "config" | "report" | "other";
  scope?: "package" | "work";
  url: string;
};

export type VisualAssetItem = {
  key: string;
  assetId: string;
  recordId: string | null;
  fileName: string;
  relativePath: string | null;
  url: string | null;
  prompt: string | null;
  status: string;
  provider: string | null;
  error: string | null;
  size: number | null;
  updatedAt: string | null;
  canRegenerate: boolean;
};

export type ModelAssetItem = {
  name: string;
  path: string;
  size: number;
  updatedAt: string;
  url: string;
};

export type WorkspaceReportItem = {
  name: string;
  path: string;
  size: number;
  updatedAt: string;
  url: string;
};

export type PlaytestFrameItem = {
  id: string;
  name: string;
  label: string;
  path: string;
  size: number;
  updatedAt: string;
  url: string;
};

export type TaskWorkspaceSnapshot = {
  exists: boolean;
  isolatedPackage: boolean;
  gameSlug: string | null;
  location: "archived" | "staging" | "custom" | null;
  hasPlayableIndex: boolean;
  previewUrl: string | null;
  exportUrl: string | null;
  posterUrl: string | null;
  iconUrl: string | null;
  manifest: Record<string, unknown> | null;
  files: WorkspaceFileEntry[];
  visualAssets: VisualAssetItem[];
  modelAssets: ModelAssetItem[];
  playtestFrames: PlaytestFrameItem[];
  reports: WorkspaceReportItem[];
};

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".avif"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".ogg", ".wav", ".m4a", ".aac", ".webm"]);
const MODEL_EXTENSIONS = new Set([".glb", ".gltf"]);
const CODE_EXTENSIONS = new Set([".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".css"]);
const CONFIG_EXTENSIONS = new Set([".json", ".webmanifest", ".yaml", ".yml"]);
const SKIP_DIRECTORIES = new Set(["node_modules", ".git", "__pycache__", ".cache", "sessions"]);
const MAX_WORKSPACE_FILES = 320;

function previewHref(taskId: string, relativePath: string) {
  const encodedSegments = relativePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/api/tasks/${encodeURIComponent(taskId)}/preview/${encodedSegments}`;
}

function normalizeContainerOrHostRel(productionRoot: string, rawPath: string): { relative: string; location: "archived" | "staging" | "custom" } | null {
  const normalizedSlashes = rawPath.replaceAll("\\", "/");
  const batchesMarker = normalizedSlashes.match(/(?:^|\/)batches\/(.+?)\/?$/i);
  if (batchesMarker?.[1]) {
    const sub = batchesMarker[1].replace(/^\/+|\/+$/g, "");
    if (sub && !sub.split("/").includes("..")) {
      return { relative: sub, location: sub.startsWith(".staging/") ? "staging" : "archived" };
    }
  }
  const knownPattern = normalizedSlashes.match(/(?:^|\/)(\.staging\/Batch-\d+\/[^/]+(?:\/package\/[^/]+)?|Batch-\d+\/[^/]+)\/?$/i);
  if (knownPattern?.[1]) {
    return {
      relative: knownPattern[1],
      location: knownPattern[1].startsWith(".staging/") ? "staging" : "archived",
    };
  }
  const rootResolved = path.resolve(productionRoot);
  const candidateAbs = path.resolve(rawPath);
  const rel = path.relative(rootResolved, candidateAbs);
  if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
    const clean = rel.replaceAll("\\", "/");
    return { relative: clean, location: clean.startsWith(".staging/") ? "staging" : "custom" };
  }
  return null;
}

function candidateWorkspacePaths(productionRoot: string, task: TaskPathContext): Array<{ relative: string; location: "archived" | "staging" | "custom" }> {
  const candidates: Array<{ relative: string; location: "archived" | "staging" | "custom" }> = [];
  const seen = new Set<string>();
  const push = (relative: string, location: "archived" | "staging" | "custom") => {
    const normalized = relative.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    if (!normalized || normalized.includes("\0") || normalized.split("/").includes("..")) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    candidates.push({ relative: normalized, location });
  };

  const batchCode = task.batch?.code?.trim();
  const slug = task.gameSlug?.trim();
  if (batchCode && /^Batch-\d+$/i.test(batchCode) && Number.isInteger(task.gameNumber) && task.gameNumber > 0) {
    const padded = String(task.gameNumber).padStart(3, "0");
    if (slug && /^[A-Za-z0-9-]+$/.test(slug)) {
      push(`${batchCode}/${slug}`, "archived");
    }
    push(`.staging/${batchCode}/slot-${padded}`, "staging");
    push(`${batchCode}/Game-${padded}`, "archived");
    push(`.staging/${batchCode}/Game-${padded}`, "staging");
  }

  for (const rawPath of [task.artifactPath, task.workspacePath, task.packagePath]) {
    if (!rawPath) continue;
    const mapped = normalizeContainerOrHostRel(productionRoot, rawPath);
    if (mapped) push(mapped.relative, mapped.location);
  }

  return candidates;
}

export type LocatedTaskLayout = {
  root: string;
  packageRoot: string;
  isolatedPackage: boolean;
  gameSlug: string | null;
  relativeToProduction: string;
  location: "archived" | "staging" | "custom";
};

export async function locateTaskWorkspace(
  productionRoot: string,
  task: TaskPathContext,
): Promise<LocatedTaskLayout | null> {
  const rootExists = await stat(productionRoot).then((info) => info.isDirectory(), () => false);
  if (!rootExists) return null;

  for (const candidate of candidateWorkspacePaths(productionRoot, task)) {
    try {
      const resolved = await resolveBatchPath(productionRoot, candidate.relative);
      const info = await lstat(resolved.target);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;

      const packageContainer = path.join(resolved.target, "package");
      const hasPkgContainer = await lstat(packageContainer).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false);
      if (hasPkgContainer) {
        const preferredSlug = task.gameSlug?.trim();
        if (preferredSlug && /^[A-Za-z0-9-]+$/.test(preferredSlug)) {
          const slugDir = path.join(packageContainer, preferredSlug);
          const slugExists = await lstat(slugDir).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false);
          if (slugExists) {
            return {
              root: resolved.target,
              packageRoot: slugDir,
              isolatedPackage: true,
              gameSlug: preferredSlug,
              relativeToProduction: resolved.relativePath,
              location: candidate.location,
            };
          }
        }
        const entries = await readdir(packageContainer, { withFileTypes: true }).catch(() => []);
        const subdirs = entries.filter((e) => e.isDirectory() && !e.isSymbolicLink() && /^[A-Za-z0-9-]+$/.test(e.name));
        if (subdirs.length > 0) {
          const chosen = subdirs[0]!;
          return {
            root: resolved.target,
            packageRoot: path.join(packageContainer, chosen.name),
            isolatedPackage: true,
            gameSlug: chosen.name,
            relativeToProduction: resolved.relativePath,
            location: candidate.location,
          };
        }
        return {
          root: resolved.target,
          packageRoot: resolved.target,
          isolatedPackage: true,
          gameSlug: preferredSlug || null,
          relativeToProduction: resolved.relativePath,
          location: candidate.location,
        };
      }

      const folderLeaf = path.basename(resolved.target);
      return {
        root: resolved.target,
        packageRoot: resolved.target,
        isolatedPackage: false,
        gameSlug: task.gameSlug?.trim() || (/^[A-Za-z0-9-]+$/.test(folderLeaf) ? folderLeaf : null),
        relativeToProduction: resolved.relativePath,
        location: candidate.location,
      };
    } catch {
      // Candidate directory does not exist yet or was rejected; try next candidate.
    }
  }
  return null;
}

export async function summarizeTaskVisuals(productionRoot: string, task: TaskPathContext) {
  const found = await locateTaskWorkspace(productionRoot, task);
  if (!found) {
    return { workspaceExists: false, hasPlayableIndex: false, posterUrl: null as string | null, iconUrl: null as string | null };
  }
  const checkFile = async (rel: string) => {
    try {
      const resolved = await resolveBatchPath(found.packageRoot, rel);
      const info = await lstat(resolved.target);
      return info.isFile() && !info.isSymbolicLink();
    } catch {
      return false;
    }
  };
  const [hasIndex, hasPosterJpg, hasPosterPng, hasPosterWebp, hasIcon] = await Promise.all([
    checkFile("index.html"),
    checkFile("cover/poster.jpg"),
    checkFile("cover/poster.png"),
    checkFile("cover/poster.webp"),
    checkFile("icon.png"),
  ]);
  const posterRel = hasPosterJpg ? "cover/poster.jpg" : hasPosterPng ? "cover/poster.png" : hasPosterWebp ? "cover/poster.webp" : null;
  return {
    workspaceExists: true,
    hasPlayableIndex: hasIndex,
    posterUrl: posterRel ? previewHref(task.id, posterRel) : null,
    iconUrl: hasIcon ? previewHref(task.id, "icon.png") : null,
  };
}

export async function resolveTaskPreviewFile(
  productionRoot: string,
  task: TaskPathContext,
  requestedSubPath = "",
): Promise<{ rootDir: string; sendPath: string; filePath: string; relativePath: string } | null> {
  const cleanSubPath = requestedSubPath.replace(/^\/+/, "") || "index.html";
  const found = await locateTaskWorkspace(productionRoot, task);
  if (!found) return null;

  if (cleanSubPath.startsWith("_work/")) {
    const workRel = cleanSubPath.slice("_work/".length);
    if (!workRel) return null;
    const resolved = await resolveBatchPath(found.root, workRel);
    const info = await lstat(resolved.target);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    return {
      rootDir: resolved.root,
      sendPath: resolved.relativePath,
      filePath: resolved.target,
      relativePath: `_work/${resolved.relativePath}`,
    };
  }

  const resolved = await resolveBatchPath(found.packageRoot, cleanSubPath);
  const info = await lstat(resolved.target);
  if (info.isSymbolicLink() || !info.isFile()) return null;
  return {
    rootDir: resolved.root,
    sendPath: resolved.relativePath,
    filePath: resolved.target,
    relativePath: resolved.relativePath,
  };
}

function classifyFile(relativePath: string, scope: "package" | "work" = "package"): WorkspaceFileEntry["category"] {
  const lower = relativePath.toLowerCase();
  const ext = path.posix.extname(lower);
  if (MODEL_EXTENSIONS.has(ext)) return "model";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (
    scope === "work" && (lower.endsWith(".md") || lower.startsWith("logs/") || lower.startsWith("reports/"))
  ) {
    return "report";
  }
  if (lower === "review-report.md" || lower.startsWith("reports/") || lower.startsWith("logs/")) return "report";
  if (CONFIG_EXTENSIONS.has(ext)) return "config";
  if (CODE_EXTENSIONS.has(ext)) return "code";
  return "other";
}

async function readSafeJsonSummary(gameRoot: string, candidates: string[]): Promise<Record<string, unknown> | null> {
  for (const rel of candidates) {
    try {
      const resolved = await resolveBatchPath(gameRoot, rel);
      const info = await lstat(resolved.target);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 256_000) continue;
      const parsed = JSON.parse(await readFile(resolved.target, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore missing or malformed JSON files.
    }
  }
  return null;
}

async function walkTree(
  baseDir: string,
  taskId: string,
  scope: "package" | "work",
  urlPrefix = "",
  limit = MAX_WORKSPACE_FILES,
): Promise<WorkspaceFileEntry[]> {
  const files: WorkspaceFileEntry[] = [];
  const queue: Array<{ abs: string; rel: string }> = [{ abs: baseDir, rel: "" }];
  while (queue.length > 0 && files.length < limit) {
    const current = queue.shift()!;
    const entries = await readdir(current.abs, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= limit) break;
      if (entry.isSymbolicLink()) continue;
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      const targetAbs = path.join(current.abs, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        if (scope === "work" && entry.name === "package") continue;
        if (rel === "reports/sessions") continue;
        queue.push({ abs: targetAbs, rel });
      } else if (entry.isFile()) {
        const info = await stat(targetAbs).catch(() => null);
        if (!info) continue;
        const hrefRel = urlPrefix ? `${urlPrefix}/${rel}` : rel;
        files.push({
          path: urlPrefix ? `[work]/${rel}` : rel,
          name: entry.name,
          size: info.size,
          updatedAt: info.mtime.toISOString(),
          category: classifyFile(rel, scope),
          scope,
          url: previewHref(taskId, hrefRel),
        });
      }
    }
  }
  return files;
}

export async function inspectTaskWorkspace(
  productionRoot: string,
  task: TaskPathContext,
  dbAssets: AssetGenerationRow[] = [],
): Promise<TaskWorkspaceSnapshot> {
  const found = await locateTaskWorkspace(productionRoot, task);
  if (!found) {
    return {
      exists: false,
      isolatedPackage: false,
      gameSlug: task.gameSlug ?? null,
      location: null,
      hasPlayableIndex: false,
      previewUrl: null,
      exportUrl: null,
      posterUrl: null,
      iconUrl: null,
      manifest: null,
      files: [],
      visualAssets: dbAssets.map((asset) => ({
        key: `db-${asset.id}`,
        assetId: asset.assetId,
        recordId: asset.id,
        fileName: asset.outputPath ? path.posix.basename(asset.outputPath.replaceAll("\\", "/")) : asset.assetId,
        relativePath: null,
        url: null,
        prompt: asset.prompt,
        status: asset.status,
        provider: asset.provider,
        error: asset.error,
        size: null,
        updatedAt: new Date(asset.updatedAt).toISOString(),
        canRegenerate: true,
      })),
      modelAssets: [],
      playtestFrames: [],
      reports: [],
    };
  }

  const packageFiles = found.packageRoot !== found.root || !found.isolatedPackage
    ? await walkTree(found.packageRoot, task.id, "package", "")
    : [];
  const workFiles = found.isolatedPackage
    ? await walkTree(found.root, task.id, "work", "_work", 80)
    : [];
  const files = [...packageFiles, ...workFiles];

  const byPath = new Map(packageFiles.map((file) => [file.path, file]));
  const hasPlayableIndex = byPath.has("index.html");
  const posterFile = byPath.get("cover/poster.jpg") ?? byPath.get("cover/poster.png") ?? byPath.get("cover/poster.webp") ?? null;
  const iconFile = byPath.get("icon.png") ?? null;
  const manifest = await readSafeJsonSummary(found.packageRoot, ["manifest.json", "game_config.json", "game-config.json"]);

  const matchedImagePaths = new Set<string>();
  const seenAssetIds = new Set<string>();
  const visualAssets: VisualAssetItem[] = [];

  for (const record of dbAssets) {
    if (seenAssetIds.has(record.assetId)) continue;
    seenAssetIds.add(record.assetId);
    let matchedFile: WorkspaceFileEntry | undefined;
    if (record.outputPath) {
      const normalizedOut = record.outputPath.replaceAll("\\", "/");
      matchedFile = byPath.get(normalizedOut);
      if (!matchedFile) {
        const assetsIdx = normalizedOut.lastIndexOf("assets/");
        if (assetsIdx >= 0) matchedFile = byPath.get(normalizedOut.slice(assetsIdx));
      }
      if (!matchedFile) {
        const coverIdx = normalizedOut.lastIndexOf("cover/");
        if (coverIdx >= 0) matchedFile = byPath.get(normalizedOut.slice(coverIdx));
      }
      if (!matchedFile) {
        const baseName = path.posix.basename(normalizedOut);
        matchedFile = packageFiles.find((item) => item.category === "image" && item.name === baseName);
      }
    }
    if (!matchedFile) {
      matchedFile = packageFiles.find(
        (item) => item.category === "image" && path.posix.basename(item.name, path.posix.extname(item.name)) === record.assetId,
      );
    }
    if (matchedFile) matchedImagePaths.add(matchedFile.path);
    visualAssets.push({
      key: `db-${record.id}`,
      assetId: record.assetId,
      recordId: record.id,
      fileName: matchedFile?.name ?? (record.outputPath ? path.posix.basename(record.outputPath.replaceAll("\\", "/")) : record.assetId),
      relativePath: matchedFile?.path ?? null,
      url: matchedFile?.url ?? null,
      prompt: record.prompt,
      status: matchedFile && record.status !== "generated" ? "generated" : record.status,
      provider: record.provider,
      error: record.error,
      size: matchedFile?.size ?? null,
      updatedAt: matchedFile?.updatedAt ?? new Date(record.updatedAt).toISOString(),
      canRegenerate: true,
    });
  }

  for (const file of packageFiles) {
    if (file.category !== "image" || matchedImagePaths.has(file.path)) continue;
    // Skip duplicate assets/icon.png or assets/poster.png if root icon.png or cover/poster.jpg was already matched
    const stem = path.posix.basename(file.name, path.posix.extname(file.name));
    if (seenAssetIds.has(stem) && (stem === "icon" || stem === "poster")) continue;
    visualAssets.push({
      key: `file-${file.path}`,
      assetId: stem,
      recordId: null,
      fileName: file.name,
      relativePath: file.path,
      url: file.url,
      prompt: null,
      status: "file",
      provider: null,
      error: null,
      size: file.size,
      updatedAt: file.updatedAt,
      canRegenerate: false,
    });
  }

  const seenModelNames = new Set<string>();
  const modelAssets: ModelAssetItem[] = [...packageFiles, ...workFiles]
    .filter((file) => {
      if (file.category !== "model") return false;
      if (seenModelNames.has(file.name)) return false;
      seenModelNames.add(file.name);
      return true;
    })
    .map((file) => ({
      name: file.name,
      path: file.path,
      size: file.size,
      updatedAt: file.updatedAt,
      url: file.url,
    }));

  const FRAME_LABELS: Record<string, string> = {
    "01-home-cover.png": "01 · 首页封面",
    "02-onboarding-3s.png": "02 · 开局3秒钩子",
    "03-action-climax.png": "03 · 交互高潮层级",
    "04-result-loop.png": "04 · 结算与重开闭环",
  };
  const playtestFrames: PlaytestFrameItem[] = workFiles
    .filter((file) => file.category === "image" && file.path.includes("playtest-frames/"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((file) => ({
      id: path.posix.basename(file.name, path.posix.extname(file.name)),
      name: file.name,
      label: FRAME_LABELS[file.name] || file.name,
      path: file.path,
      size: file.size,
      updatedAt: file.updatedAt,
      url: file.url,
    }));

  const reports: WorkspaceReportItem[] = files
    .filter((file) => file.category === "report" && (file.name.endsWith(".md") || file.name.endsWith(".json")))
    .map((file) => ({
      name: file.name,
      path: file.path,
      size: file.size,
      updatedAt: file.updatedAt,
      url: file.url,
    }));

  return {
    exists: true,
    isolatedPackage: found.isolatedPackage,
    gameSlug: found.gameSlug ?? (typeof manifest?.name === "string" ? manifest.name : null),
    location: found.location,
    hasPlayableIndex,
    previewUrl: hasPlayableIndex ? previewHref(task.id, "index.html") : null,
    exportUrl: hasPlayableIndex ? `/api/tasks/${encodeURIComponent(task.id)}/export` : null,
    posterUrl: posterFile?.url ?? null,
    iconUrl: iconFile?.url ?? null,
    manifest,
    files,
    visualAssets,
    modelAssets,
    playtestFrames,
    reports,
  };
}

export { InvalidBatchPathError };
