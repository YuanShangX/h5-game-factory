import { lstat, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { InvalidBatchPathError, resolveBatchPath } from "./safe-path.js";

export type TaskPathContext = {
  id: string;
  gameNumber: number;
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
  category: "image" | "audio" | "code" | "config" | "report" | "other";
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

export type WorkspaceReportItem = {
  name: string;
  path: string;
  size: number;
  updatedAt: string;
  url: string;
};

export type TaskWorkspaceSnapshot = {
  exists: boolean;
  location: "archived" | "staging" | "custom" | null;
  hasPlayableIndex: boolean;
  previewUrl: string | null;
  posterUrl: string | null;
  iconUrl: string | null;
  manifest: Record<string, unknown> | null;
  files: WorkspaceFileEntry[];
  visualAssets: VisualAssetItem[];
  reports: WorkspaceReportItem[];
};

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".avif"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".ogg", ".wav", ".m4a", ".aac", ".webm"]);
const CODE_EXTENSIONS = new Set([".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".css"]);
const CONFIG_EXTENSIONS = new Set([".json", ".webmanifest", ".yaml", ".yml"]);
const SKIP_DIRECTORIES = new Set(["node_modules", ".git", "__pycache__", ".cache"]);
const MAX_WORKSPACE_FILES = 260;

function previewHref(taskId: string, relativePath: string) {
  const encodedSegments = relativePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/api/tasks/${encodeURIComponent(taskId)}/preview/${encodedSegments}`;
}

function candidateRelativePaths(productionRoot: string, task: TaskPathContext): Array<{ relative: string; location: "archived" | "staging" | "custom" }> {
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
  if (batchCode && /^Batch-\d+$/i.test(batchCode) && Number.isInteger(task.gameNumber) && task.gameNumber > 0) {
    const gameFolder = `Game-${String(task.gameNumber).padStart(3, "0")}`;
    push(`${batchCode}/${gameFolder}`, "archived");
    push(`.staging/${batchCode}/${gameFolder}`, "staging");
  }

  const rootResolved = path.resolve(productionRoot);
  for (const rawPath of [task.artifactPath, task.workspacePath]) {
    if (!rawPath) continue;
    const normalizedSlashes = rawPath.replaceAll("\\", "/");
    const match = normalizedSlashes.match(/(?:^|\/)(\.staging\/Batch-\d+\/Game-\d+|Batch-\d+\/Game-\d+)\/?$/i);
    if (match?.[1]) {
      push(match[1], match[1].startsWith(".staging/") ? "staging" : "archived");
      continue;
    }
    const candidateAbs = path.resolve(rawPath);
    const rel = path.relative(rootResolved, candidateAbs);
    if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
      push(rel, rel.replaceAll("\\", "/").startsWith(".staging/") ? "staging" : "custom");
    }
  }

  return candidates;
}

export async function locateTaskWorkspace(
  productionRoot: string,
  task: TaskPathContext,
): Promise<{ root: string; relativeToProduction: string; location: "archived" | "staging" | "custom" } | null> {
  const rootExists = await stat(productionRoot).then((info) => info.isDirectory(), () => false);
  if (!rootExists) return null;

  for (const candidate of candidateRelativePaths(productionRoot, task)) {
    try {
      const resolved = await resolveBatchPath(productionRoot, candidate.relative);
      const info = await lstat(resolved.target);
      if (info.isDirectory() && !info.isSymbolicLink()) {
        return {
          root: resolved.target,
          relativeToProduction: resolved.relativePath,
          location: candidate.location,
        };
      }
    } catch {
      // Candidate directory does not exist yet or was rejected; try the next safe candidate.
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
      const resolved = await resolveBatchPath(found.root, rel);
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
): Promise<{ filePath: string; relativePath: string } | null> {
  const cleanSubPath = requestedSubPath.replace(/^\/+/, "") || "index.html";
  const found = await locateTaskWorkspace(productionRoot, task);
  if (!found) return null;

  const resolved = await resolveBatchPath(found.root, cleanSubPath);
  const info = await lstat(resolved.target);
  if (info.isSymbolicLink() || !info.isFile()) return null;
  return { filePath: resolved.target, relativePath: resolved.relativePath };
}

function classifyFile(relativePath: string): WorkspaceFileEntry["category"] {
  const lower = relativePath.toLowerCase();
  const ext = path.posix.extname(lower);
  if (lower === "review-report.md" || lower.startsWith("reports/")) return "report";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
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

export async function inspectTaskWorkspace(
  productionRoot: string,
  task: TaskPathContext,
  dbAssets: AssetGenerationRow[] = [],
): Promise<TaskWorkspaceSnapshot> {
  const found = await locateTaskWorkspace(productionRoot, task);
  if (!found) {
    return {
      exists: false,
      location: null,
      hasPlayableIndex: false,
      previewUrl: null,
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
      reports: [],
    };
  }

  const files: WorkspaceFileEntry[] = [];
  const queue: Array<{ abs: string; rel: string }> = [{ abs: found.root, rel: "" }];

  while (queue.length > 0 && files.length < MAX_WORKSPACE_FILES) {
    const current = queue.shift()!;
    const entries = await readdir(current.abs, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_WORKSPACE_FILES) break;
      if (entry.isSymbolicLink()) continue;
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      const targetAbs = path.join(current.abs, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name) || rel === "reports/sessions") continue;
        queue.push({ abs: targetAbs, rel });
      } else if (entry.isFile()) {
        const info = await stat(targetAbs).catch(() => null);
        if (!info) continue;
        files.push({
          path: rel,
          name: entry.name,
          size: info.size,
          updatedAt: info.mtime.toISOString(),
          category: classifyFile(rel),
          url: previewHref(task.id, rel),
        });
      }
    }
  }

  const byPath = new Map(files.map((file) => [file.path, file]));
  const hasPlayableIndex = byPath.has("index.html");
  const posterFile = byPath.get("cover/poster.jpg") ?? byPath.get("cover/poster.png") ?? byPath.get("cover/poster.webp") ?? null;
  const iconFile = byPath.get("icon.png") ?? null;
  const manifest = await readSafeJsonSummary(found.root, ["manifest.json", "game_config.json", "game-config.json"]);

  const matchedImagePaths = new Set<string>();
  const visualAssets: VisualAssetItem[] = [];

  for (const record of dbAssets) {
    let matchedFile: WorkspaceFileEntry | undefined;
    if (record.outputPath) {
      const normalizedOut = record.outputPath.replaceAll("\\", "/");
      matchedFile = byPath.get(normalizedOut);
      if (!matchedFile) {
        const assetsIdx = normalizedOut.lastIndexOf("assets/");
        if (assetsIdx >= 0) matchedFile = byPath.get(normalizedOut.slice(assetsIdx));
      }
      if (!matchedFile) {
        const baseName = path.posix.basename(normalizedOut);
        matchedFile = files.find((item) => item.category === "image" && item.name === baseName);
      }
    }
    if (!matchedFile) {
      matchedFile = files.find(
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
      status: record.status,
      provider: record.provider,
      error: record.error,
      size: matchedFile?.size ?? null,
      updatedAt: matchedFile?.updatedAt ?? new Date(record.updatedAt).toISOString(),
      canRegenerate: true,
    });
  }

  for (const file of files) {
    if (file.category !== "image" || matchedImagePaths.has(file.path)) continue;
    visualAssets.push({
      key: `file-${file.path}`,
      assetId: path.posix.basename(file.name, path.posix.extname(file.name)),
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

  const reports: WorkspaceReportItem[] = files
    .filter((file) => file.category === "report" && (file.path.endsWith(".md") || file.path.endsWith(".json")))
    .map((file) => ({
      name: file.name,
      path: file.path,
      size: file.size,
      updatedAt: file.updatedAt,
      url: file.url,
    }));

  return {
    exists: true,
    location: found.location,
    hasPlayableIndex,
    previewUrl: hasPlayableIndex ? previewHref(task.id, "index.html") : null,
    posterUrl: posterFile?.url ?? null,
    iconUrl: iconFile?.url ?? null,
    manifest,
    files,
    visualAssets,
    reports,
  };
}

export { InvalidBatchPathError };
