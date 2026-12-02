import { createHash } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveChromiumExecutable } from "./playtest-harness.js";
import { runLocalProcess } from "./process-runner.js";

/**
 * Copies the read-only official `h5-package-audit-workflow/scripts` suite into a temporary
 * runtime directory (`auditRoot/runtime-adapter/...`) and normalizes Windows-only path/process
 * literals so the exact same official audit checks execute identically on both Windows and Linux Docker.
 * Never touches `source/`.
 */
export async function prepareCrossPlatformAuditAdapter(auditWorkflow: string, auditRoot: string): Promise<{
  runnerEntry: string;
  sourceEntry: string;
  originalHash: string;
}> {
  const sourceScripts = path.join(auditWorkflow, "scripts");
  const sourceEntry = path.join(sourceScripts, "Invoke-H5PackageAudit.ps1");
  const runnerWorkflow = path.join(auditRoot, "runtime-adapter", "h5-package-audit-workflow");
  const runnerScripts = path.join(runnerWorkflow, "scripts");
  const runnerEntry = path.join(runnerScripts, "Invoke-H5PackageAudit.ps1");

  await mkdir(path.dirname(runnerScripts), { recursive: true });
  await cp(sourceScripts, runnerScripts, { recursive: true });

  const rawOrchestrator = await readFile(sourceEntry, "utf8");
  const originalHash = createHash("sha256").update(rawOrchestrator).digest("hex");

  let adaptedOrchestrator = rawOrchestrator
    .replace("Join-Path $skillRoot 'scripts\\package\\Test-GamePackage.ps1'", "Join-Path $skillRoot 'scripts/package/Test-GamePackage.ps1'")
    .replace("Join-Path $skillRoot 'scripts\\package\\Test-BatchPackage.ps1'", "Join-Path $skillRoot 'scripts/package/Test-BatchPackage.ps1'")
    .replace("Join-Path $skillRoot 'scripts\\runtime\\check-utf8-garbled.cjs'", "Join-Path $skillRoot 'scripts/runtime/check-utf8-garbled.cjs'")
    .replace("Join-Path $skillRoot 'scripts\\runtime\\run-file-runtime-audit.cjs'", "Join-Path $skillRoot 'scripts/runtime/run-file-runtime-audit.cjs'")
    .replace("Join-Path $skillRoot 'scripts\\qa\\runtime-lock.json'", "Join-Path $skillRoot 'scripts/qa/runtime-lock.json'")
    .replace("$targetPrefix = $target + '\\'", "$targetPrefix = $target + [IO.Path]::DirectorySeparatorChar")
    .replace(
      "($officialFound | Where-Object { $_ -like '*creator-packaging-report*' }).Count",
      "@($officialFound | Where-Object { $_ -like '*creator-packaging-report*' }).Count",
    )
    .replace(
      "$nodeCommand = (Get-Command node.exe -ErrorAction SilentlyContinue)",
      "$nodeCommand = @(Get-Command node.exe, node -ErrorAction SilentlyContinue)[0]",
    )
    .replaceAll(
      "-FilePath 'powershell.exe'",
      "-FilePath ($(if (Get-Command pwsh -ErrorAction SilentlyContinue) { 'pwsh' } else { 'powershell.exe' }))",
    );

  const withUtf8Bom = (text: string) => (text.startsWith("\uFEFF") ? text : `\uFEFF${text}`);
  await writeFile(runnerEntry, withUtf8Bom(adaptedOrchestrator), "utf8");

  const staticCheckerPath = path.join(runnerScripts, "package", "Test-GamePackage.ps1");
  const rawStatic = await readFile(staticCheckerPath, "utf8");
  const adaptedStatic = rawStatic
    .replace(
      "$path = Join-Path $root ($relative.Replace('/', '\\'))",
      "$path = Join-Path $root ($relative.Replace('/', [string][IO.Path]::DirectorySeparatorChar))",
    )
    .replace(
      "$file.FullName.StartsWith(($coverRoot.TrimEnd('\\') + '\\'), [StringComparison]::OrdinalIgnoreCase)",
      "$file.FullName.StartsWith(($coverRoot.TrimEnd('\\', '/') + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)",
    )
    .replace("Join-Path $root 'cover\\poster.jpg'", "Join-Path $root 'cover/poster.jpg'")
    .replace("Join-Path $root 'cover\\preview.mp4'", "Join-Path $root 'cover/preview.mp4'")
    .replace(
      /\$url\s*=\s*\(\[string\]\$asset\.url\)\.Replace\('\/',\s*'\\'\)[\s\S]*?-not\s*\(Test-Path\s+-LiteralPath\s+\$candidate\s+-PathType\s+Leaf\)\)\s*\{/,
      [
        "$rawUrl = [string]$asset.url",
        "        $url = $rawUrl.Replace('\\', '/').Replace('/', [string][IO.Path]::DirectorySeparatorChar)",
        "        if ($rawUrl.StartsWith('/') -or $rawUrl.StartsWith('\\') -or [IO.Path]::IsPathRooted($url) -or $rawUrl -match '^[a-zA-Z][a-zA-Z0-9+.-]*:') {",
        "            $assetProblems.Add(\"non-local asset url for ${id}: $($asset.url)\")",
        "        } else {",
        "            $candidate = [IO.Path]::GetFullPath((Join-Path $root $url))",
        "            if (-not $candidate.StartsWith(($root + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $candidate -PathType Leaf)) {",
      ].join("\n"),
    )
    .replace("Join-Path $PSScriptRoot '..\\qa\\runtime-lock.json'", "Join-Path $PSScriptRoot '../qa/runtime-lock.json'");

  await writeFile(staticCheckerPath, withUtf8Bom(adaptedStatic), "utf8");

  const fileRuntimePath = path.join(runnerScripts, "runtime", "run-file-runtime-audit.cjs");
  const rawFileRuntime = await readFile(fileRuntimePath, "utf8");
  const adaptedFileRuntime = rawFileRuntime
    .replace(
      "  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'",
      "  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',\n  '/usr/bin/chromium',\n  '/usr/bin/chromium-browser',\n  '/usr/bin/google-chrome'",
    )
    .replace(
      "args: ['--allow-file-access-from-files', '--disable-web-security']",
      "args: ['--allow-file-access-from-files', '--disable-web-security', '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio']",
    );

  await writeFile(fileRuntimePath, adaptedFileRuntime, "utf8");

  return { runnerEntry, sourceEntry, originalHash };
}

export async function executeOfficialPackageAudit(options: {
  packageDir: string;
  auditWorkflow: string;
  auditRoot: string;
  projectRoot: string;
}): Promise<{ status: "PASS" | "FAIL" | "UNVERIFIED"; summary?: Record<string, unknown>; error?: string }> {
  const { runnerEntry, sourceEntry, originalHash } = await prepareCrossPlatformAuditAdapter(options.auditWorkflow, options.auditRoot);
  const outputRoot = path.join(options.auditRoot, "official-results");
  const officialDocsRoot = path.join(options.auditWorkflow, "official-docs", "reference_source");
  const nodeModulesPath = path.resolve(options.projectRoot, "node_modules");
  const browserPath = resolveChromiumExecutable();

  const defaultPsExe = process.platform === "win32" ? "powershell.exe" : "pwsh";
  const result = await runLocalProcess(
    process.env.PWSH_BIN || defaultPsExe,
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      runnerEntry,
      "-TargetRoot",
      options.packageDir,
      "-OutputRoot",
      outputRoot,
      "-OfficialDocsRoot",
      officialDocsRoot,
      "-MainLimitBytes",
      "20971520",
    ],
    options.auditRoot,
    8 * 60_000,
    {
      ...process.env,
      NODE_PATH: nodeModulesPath,
      ...(browserPath ? { H5_EDGE_PATH: browserPath } : {}),
    },
  );

  await writeFile(
    path.join(options.auditRoot, "audit-runtime-adapter.json"),
    JSON.stringify({ retainedSkillEntry: sourceEntry, retainedEntrySha256: originalHash, retainedSourceModified: false }, null, 2),
    "utf8",
  );

  try {
    const summary = JSON.parse(await readFile(path.join(outputRoot, "summary.json"), "utf8")) as Record<string, unknown>;
    const gameResults = Array.isArray(summary.games) ? (summary.games as Array<Record<string, unknown>>) : [];
    const gameStatus = gameResults.length === 1 ? String(gameResults[0]?.status ?? "") : "";
    const officialEvidence = summary.officialEvidence as { complete?: boolean } | undefined;
    if (summary.status === "FAIL" || gameStatus === "FAIL") return { status: "FAIL", summary };
    if (result.code === 0 && summary.status === "PASS" && gameStatus === "PASS" && officialEvidence?.complete === true) {
      return { status: "PASS", summary };
    }
    return {
      status: "UNVERIFIED",
      summary,
      error: result.code === 127 ? "PowerShell Core is unavailable." : `Official audit exit=${result.code}; status=${String(summary.status)}.`,
    };
  } catch {
    return { status: "UNVERIFIED", error: `Official audit did not produce summary.json (exit=${result.code}): ${result.output.slice(-2000)}` };
  }
}
