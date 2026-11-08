import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

export class InvalidBatchPathError extends Error {
  constructor() { super("Invalid batch path"); }
}

export async function resolveBatchPath(root: string, requestedPath = "") {
  const relativePath = requestedPath.replaceAll("\\", "/");
  if (relativePath.includes("\0") || path.posix.isAbsolute(relativePath) || relativePath.split("/").includes("..")) {
    throw new InvalidBatchPathError();
  }

  const lexicalRoot = path.resolve(root);
  const resolvedParent = await realpath(path.dirname(lexicalRoot));
  const resolvedRoot = await realpath(lexicalRoot);
  if ((await lstat(lexicalRoot)).isSymbolicLink() || resolvedRoot !== path.resolve(resolvedParent, path.basename(lexicalRoot))) {
    throw new InvalidBatchPathError();
  }
  const lexicalTarget = path.resolve(resolvedRoot, relativePath || ".");
  assertContained(resolvedRoot, lexicalTarget);

  const target = await realpath(lexicalTarget);
  assertContained(resolvedRoot, target);
  return {
    root: resolvedRoot,
    target,
    relativePath: path.relative(resolvedRoot, target).split(path.sep).join("/"),
  };
}

function assertContained(root: string, target: string) {
  const relative = path.relative(root, target);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new InvalidBatchPathError();
  }
}
