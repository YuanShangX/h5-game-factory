import { access, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "./config.js";
import { FACTORY_KIT_CSS, FACTORY_KIT_JS } from "./factory-kit-template.js";

const SLUG_ALLOWED = /[^A-Za-z0-9-]+/g;
const ALLOWED_CATEGORIES = new Set(["casual", "arcade", "puzzle", "action", "rpg", "sim", "sports", "other"]);

export function normalizeGameSlug(raw: unknown, fallbackNumber = 1): string {
  const fallback = `Game-${String(Math.max(1, fallbackNumber)).padStart(3, "0")}`;
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  const cleaned = raw
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(SLUG_ALLOWED, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  if (!cleaned || !/^[A-Za-z0-9-]+$/.test(cleaned)) return fallback;
  return cleaned
    .split("-")
    .filter(Boolean)
    .map((part) => (/^\d+$/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("-");
}

export function resolveTaskPackageDir(workspacePath: string, gameSlug: string): string {
  return path.join(path.resolve(workspacePath), "package", gameSlug);
}

export async function findExistingPackageDir(workspacePath: string, preferredSlug?: string | null): Promise<{ dir: string; slug: string } | null> {
  const ws = path.resolve(workspacePath);
  const pkgContainer = path.join(ws, "package");
  if (preferredSlug) {
    const candidate = path.join(pkgContainer, preferredSlug);
    if (await stat(candidate).then((s) => s.isDirectory(), () => false)) {
      return { dir: candidate, slug: preferredSlug };
    }
  }
  const entries = await readdir(pkgContainer, { withFileTypes: true }).catch(() => []);
  const subdirs = entries.filter((e) => e.isDirectory() && /^[A-Za-z0-9-]+$/.test(e.name));
  if (subdirs.length > 0) {
    const chosen = subdirs[0]!;
    return { dir: path.join(pkgContainer, chosen.name), slug: chosen.name };
  }
  return null;
}

export type ScaffoldOptions = {
  workspacePath: string;
  gameSlug: string;
  renderMode: "2d" | "3d";
  category?: string;
  shortDescription?: string;
  styleIndex?: number;
};

export async function scaffoldGameWorkspace(options: ScaffoldOptions): Promise<{
  workspaceRoot: string;
  workDir: string;
  logsDir: string;
  packageDir: string;
  gameSlug: string;
}> {
  const workspaceRoot = path.resolve(options.workspacePath);
  const gameSlug = normalizeGameSlug(options.gameSlug);
  const workDir = path.join(workspaceRoot, "work");
  const logsDir = path.join(workspaceRoot, "logs");
  const packageDir = path.join(workspaceRoot, "package", gameSlug);

  await Promise.all([
    mkdir(path.join(workDir, "blender"), { recursive: true }),
    mkdir(logsDir, { recursive: true }),
    mkdir(path.join(workspaceRoot, "reports", "sessions"), { recursive: true }),
    mkdir(path.join(packageDir, "assets"), { recursive: true }),
    mkdir(path.join(packageDir, "cover"), { recursive: true }),
    mkdir(path.join(packageDir, "css"), { recursive: true }),
    mkdir(path.join(packageDir, "js"), { recursive: true }),
  ]);

  if (options.renderMode === "3d") {
    await Promise.all([
      mkdir(path.join(packageDir, "vendor"), { recursive: true }),
      mkdir(path.join(packageDir, "assets", "models"), { recursive: true }),
    ]);
    const vendorSrc = path.join(config.assetsLibraryRoot, "vendor", "three-h5.min.js");
    const vendorDest = path.join(packageDir, "vendor", "three-h5.min.js");
    if (await stat(vendorSrc).then((s) => s.isFile(), () => false)) {
      await copyFile(vendorSrc, vendorDest);
    }
  }

  const category = ALLOWED_CATEGORIES.has(String(options.category || "").toLowerCase())
    ? String(options.category).toLowerCase()
    : "arcade";
  const shortDesc = String(options.shortDescription || `Play ${gameSlug.replace(/-/g, " ")} in portrait mobile mode.`)
    .replace(/[\r\n<>]/g, " ")
    .trim()
    .slice(0, 78);

  const manifestPath = path.join(packageDir, "manifest.json");
  if (!(await fileExists(manifestPath))) {
    await writeFile(
      manifestPath,
      JSON.stringify(
        {
          name: gameSlug,
          short_name: gameSlug,
          shortDescription: shortDesc || `${gameSlug} mobile H5 game`,
          version: "1.0.0",
          category,
          languages: ["en"],
          orientation: "portrait",
          cover: { poster: "cover/poster.jpg" },
        },
        null,
        2,
      ),
      "utf8",
    );
  } else {
    await enforceManifestNameSync(packageDir, gameSlug);
  }

  const gameConfigPath = path.join(packageDir, "game_config.json");
  if (!(await fileExists(gameConfigPath))) {
    await writeFile(
      gameConfigPath,
      JSON.stringify(
        {
          difficulty: 1.0,
          startingLives: 3,
          levelCount: 8,
          scoreMultiplier: 1,
          bgmVolume: 0.45,
          sfxVolume: 0.7,
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  const assetMapPath = path.join(packageDir, "asset_map.json");
  if (!(await fileExists(assetMapPath))) {
    await writeFile(assetMapPath, JSON.stringify({ assets: [] }, null, 2), "utf8");
  }

  const iconPath = path.join(packageDir, "icon.png");
  if (!(await fileExists(iconPath))) {
    const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2563eb"/><stop offset="100%" stop-color="#7c3aed"/></linearGradient></defs>
      <rect width="512" height="512" rx="112" fill="url(#g)"/>
      <circle cx="256" cy="230" r="108" fill="#ffffff" fill-opacity="0.18"/>
      <polygon points="222,178 322,230 222,282" fill="#ffffff"/>
    </svg>`;
    await sharp(Buffer.from(iconSvg)).resize(512, 512).png().toFile(iconPath);
  }

  const posterPath = path.join(packageDir, "cover", "poster.jpg");
  if (!(await fileExists(posterPath))) {
    const posterSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280" viewBox="0 0 720 1280">
      <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="55%" stop-color="#1e3a8a"/><stop offset="100%" stop-color="#312e81"/></linearGradient></defs>
      <rect width="720" height="1280" fill="url(#bg)"/>
      <circle cx="360" cy="520" r="210" fill="#38bdf8" fill-opacity="0.16"/>
      <circle cx="360" cy="520" r="130" fill="#f59e0b" fill-opacity="0.24"/>
    </svg>`;
    await sharp(Buffer.from(posterSvg)).resize(720, 1280).jpeg({ quality: 82 }).toFile(posterPath);
  }

  const cssPath = path.join(packageDir, "css", "game.css");
  if (!(await fileExists(cssPath))) {
    await writeFile(cssPath, FACTORY_KIT_CSS, "utf8");
  }

  await syncPlatformRuntimeFiles(packageDir, gameSlug, options.renderMode);
  return { workspaceRoot, workDir, logsDir, packageDir, gameSlug };
}

export async function syncPlatformRuntimeFiles(packageDir: string, gameSlug: string, renderMode?: "2d" | "3d") {
  let gameConfigObj: Record<string, unknown> = { difficulty: 1 };
  let assetMapObj: { assets: Array<Record<string, unknown>> } = { assets: [] };
  try {
    gameConfigObj = JSON.parse(await readFile(path.join(packageDir, "game_config.json"), "utf8")) as Record<string, unknown>;
  } catch { /* keep fallback */ }
  try {
    assetMapObj = JSON.parse(await readFile(path.join(packageDir, "asset_map.json"), "utf8")) as { assets: Array<Record<string, unknown>> };
  } catch { /* keep fallback */ }

  await mkdir(path.join(packageDir, "js"), { recursive: true });
  const dataJsPath = path.join(packageDir, "js", "platform-data.js");
  await writeFile(
    dataJsPath,
    `/* Auto-synced offline mirror for file:// and WebView compatibility */
window.__GAME_CONFIG_DATA__ = ${JSON.stringify(gameConfigObj, null, 2)};
window.__ASSET_MAP_DATA__ = ${JSON.stringify(assetMapObj, null, 2)};
`,
    "utf8",
  );

  const bridgeJsPath = path.join(packageDir, "js", "platform-bridge.js");
  if (!(await fileExists(bridgeJsPath))) {
    await writeFile(
      bridgeJsPath,
      `/* Compliant H5 Platform Runtime Bridge (window.lib, window.gameConfig, bridge.viewport, bridge.storage) */
(function () {
  var memoryStore = {};
  var hostBridge = window.bridge || {};
  if (!hostBridge.viewport) {
    hostBridge.viewport = {
      getSafeArea: function () {
        return { top: 0, right: 0, bottom: 0, left: 0 };
      }
    };
  } else if (typeof hostBridge.viewport.getSafeArea !== "function") {
    hostBridge.viewport.getSafeArea = function () { return { top: 0, right: 0, bottom: 0, left: 0 }; };
  }
  if (!hostBridge.storage) {
    hostBridge.storage = {
      get: function (key) {
        try { return window.localStorage ? window.localStorage.getItem(String(key)) : (memoryStore[key] || null); }
        catch (_e) { return memoryStore[key] || null; }
      },
      set: function (key, value) {
        var str = typeof value === "string" ? value : JSON.stringify(value);
        memoryStore[key] = str;
        try { if (window.localStorage) window.localStorage.setItem(String(key), str); } catch (_e) {}
      },
      remove: function (key) {
        delete memoryStore[key];
        try { if (window.localStorage) window.localStorage.removeItem(String(key)); } catch (_e) {}
      }
    };
  }
  window.bridge = hostBridge;

  var configState = Object.assign({}, window.__GAME_CONFIG_DATA__ || {});
  function readByPath(obj, dotted, fallback) {
    if (!dotted) return obj;
    var parts = String(dotted).split(".");
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null || typeof cur !== "object" || !(parts[i] in cur)) return fallback;
      cur = cur[parts[i]];
    }
    return cur === undefined ? fallback : cur;
  }
  window.gameConfig = window.gameConfig || {
    source: "game_config.json",
    get: function (keyPath, fallback) { return readByPath(configState, keyPath, fallback); },
    set: function (keyPath, value) {
      var parts = String(keyPath).split(".");
      var cur = configState;
      for (var i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = value;
      return value;
    },
    all: function () { return configState; }
  };

  var assetList = (window.__ASSET_MAP_DATA__ && Array.isArray(window.__ASSET_MAP_DATA__.assets)) ? window.__ASSET_MAP_DATA__.assets : [];
  var assetIndex = {};
  for (var i = 0; i < assetList.length; i++) {
    if (assetList[i] && assetList[i].id) assetIndex[assetList[i].id] = assetList[i];
  }
  window.lib = window.lib || {
    getAsset: function (assetId) {
      var found = assetIndex[assetId];
      return found ? found.url : null;
    },
    getAssetMeta: function (assetId) {
      return assetIndex[assetId] || null;
    },
    listAssets: function () { return assetList.slice(); },
    getSafeArea: function () { return window.bridge.viewport.getSafeArea(); }
  };
})();
`,
      "utf8",
    );
  }

  const kitJsPath = path.join(packageDir, "js", "factory-kit.js");
  if (!(await fileExists(kitJsPath))) {
    await writeFile(kitJsPath, FACTORY_KIT_JS, "utf8");
  }

  const indexPath = path.join(packageDir, "index.html");
  const is3d = renderMode === "3d" || (await fileExists(path.join(packageDir, "vendor", "three-h5.min.js")));
  if (!(await fileExists(indexPath))) {
    const threeScript = is3d ? `\n  <script src="vendor/three-h5.min.js"></script>` : "";
    await writeFile(
      indexPath,
      `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <title>${gameSlug}</title>
  <link rel="icon" href="icon.png" />
  <link rel="stylesheet" href="css/game.css" />
</head>
<body>
  <div id="app-shell">
    <div id="game-frame">
      <canvas id="game-canvas"></canvas>
    </div>
  </div>${threeScript}
  <script src="js/platform-data.js"></script>
  <script src="js/platform-bridge.js"></script>
  <script src="js/factory-kit.js"></script>
  <script src="js/main.js"></script>
</body>
</html>
`,
      "utf8",
    );
  } else {
    await enforceHtmlTitleSync(packageDir, gameSlug);
  }
}

export async function enforceManifestNameSync(packageDir: string, gameSlug: string) {
  const manifestPath = path.join(packageDir, "manifest.json");
  try {
    const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    parsed.name = gameSlug;
    if ("short_name" in parsed) parsed.short_name = gameSlug;
    if (!parsed.cover || typeof parsed.cover !== "object") parsed.cover = { poster: "cover/poster.jpg" };
    else (parsed.cover as Record<string, unknown>).poster = "cover/poster.jpg";
    if (!Array.isArray(parsed.languages) || !parsed.languages.includes("en")) parsed.languages = ["en"];
    await writeFile(manifestPath, JSON.stringify(parsed, null, 2), "utf8");
  } catch { /* ignore malformed until audit flags it */ }
}

export async function enforceHtmlTitleSync(packageDir: string, gameSlug: string) {
  const indexPath = path.join(packageDir, "index.html");
  try {
    let html = await readFile(indexPath, "utf8");
    if (/<title\b[^>]*>[\s\S]*?<\/title>/i.test(html)) {
      html = html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, `<title>${gameSlug}</title>`);
    } else if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `  <title>${gameSlug}</title>\n</head>`);
    }
    await writeFile(indexPath, html, "utf8");
  } catch { /* ignore */ }
}

export async function sanitizeDeliverablePackage(packageDir: string, gameSlug: string) {
  const forbiddenDirs = ["node_modules", ".git", "screenshots", "screenshot", "test", "tests", "qa", "evidence", "reports", "logs", "garden-gpt-image-2"];
  for (const name of forbiddenDirs) {
    await rm(path.join(packageDir, name), { recursive: true, force: true }).catch(() => undefined);
  }
  await enforceManifestNameSync(packageDir, gameSlug);
  await enforceHtmlTitleSync(packageDir, gameSlug);
  await syncPlatformRuntimeFiles(packageDir, gameSlug);
}

export async function finalizeDraftPackageToSlug(options: {
  workspacePath: string;
  draftSlug: string;
  finalSlug: string;
  renderMode: "2d" | "3d";
  category?: string;
  shortDescription?: string;
}): Promise<string> {
  const ws = path.resolve(options.workspacePath);
  const draftDir = path.join(ws, "package", options.draftSlug);
  const finalDir = path.join(ws, "package", options.finalSlug);

  if (options.draftSlug !== options.finalSlug && (await fileExists(draftDir))) {
    if (await fileExists(finalDir)) {
      await cpSafe(draftDir, finalDir);
      await rm(draftDir, { recursive: true, force: true }).catch(() => undefined);
    } else {
      await rename(draftDir, finalDir);
    }
  } else if (!(await fileExists(finalDir))) {
    await scaffoldGameWorkspace({
      workspacePath: ws,
      gameSlug: options.finalSlug,
      renderMode: options.renderMode,
      category: options.category,
      shortDescription: options.shortDescription,
    });
  }

  // If 2D mode was selected and main.js doesn't reference THREE, strip pre-copied vendor bundle to save 717KB
  if (options.renderMode === "2d") {
    const mainJs = await readFile(path.join(finalDir, "js", "main.js"), "utf8").catch(() => "");
    if (!/\bTHREE\b/.test(mainJs)) {
      await rm(path.join(finalDir, "vendor"), { recursive: true, force: true }).catch(() => undefined);
      const indexPath = path.join(finalDir, "index.html");
      const html = await readFile(indexPath, "utf8").catch(() => "");
      if (html.includes("vendor/three-h5.min.js")) {
        await writeFile(indexPath, html.replace(/\s*<script[^>]*vendor\/three-h5\.min\.js[^>]*><\/script>/gi, ""), "utf8");
      }
    }
  }

  if (options.shortDescription || options.category) {
    try {
      const mPath = path.join(finalDir, "manifest.json");
      const parsed = JSON.parse(await readFile(mPath, "utf8")) as Record<string, unknown>;
      if (options.shortDescription) {
        parsed.shortDescription = String(options.shortDescription).replace(/[\r\n<>]/g, " ").trim().slice(0, 78);
      }
      if (options.category && ALLOWED_CATEGORIES.has(options.category.toLowerCase())) {
        parsed.category = options.category.toLowerCase();
      }
      await writeFile(mPath, JSON.stringify(parsed, null, 2), "utf8");
    } catch { /* ignore */ }
  }

  await sanitizeDeliverablePackage(finalDir, options.finalSlug);
  return finalDir;
}

async function cpSafe(src: string, dest: string) {
  const { cp } = await import("node:fs/promises");
  await cp(src, dest, { recursive: true, force: true });
}

async function fileExists(target: string) {
  return access(target).then(() => true, () => false);
}
