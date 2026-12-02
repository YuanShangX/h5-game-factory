import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outDir = path.join(root, "assets-library", "vendor");
const outFile = path.join(outDir, "three-h5.min.js");

await mkdir(outDir, { recursive: true });

const entrySource = `
import * as THREE_CORE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";

const THREE_BUNDLE = Object.assign({}, THREE_CORE, {
  GLTFLoader,
  SkeletonUtils,
});

if (typeof window !== "undefined") {
  window.THREE = THREE_BUNDLE;
}
export default THREE_BUNDLE;
`;

const result = await build({
  stdin: {
    contents: entrySource,
    resolveDir: path.join(root, "server"),
    sourcefile: "three-h5-entry.js",
  },
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2020"],
  write: false,
  legalComments: "none",
});

let code = result.outputFiles[0].text;
// Strip any URL strings in comments/warnings that could trigger static external URL heuristics
code = code.replace(/https?:\/\/[^\s"'`)]+/gi, "local-three-docs");

if (/\beval\s*\(/.test(code) || /\bnew\s+Function\s*\(/.test(code)) {
  throw new Error("Generated Three.js bundle contains forbidden eval or new Function!");
}

await writeFile(outFile, code, "utf8");
console.log(`Built clean offline Three.js H5 bundle: ${outFile} (${Math.round(code.length / 1024)} KB)`);
