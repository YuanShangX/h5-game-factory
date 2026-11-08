import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import process from "node:process";
import sharp from "sharp";
import { prisma } from "./db.js";
import { config, cliInheritedEnvironment } from "./config.js";
import { acquireApiCall } from "./rate-limit.js";
import { runLocalProcess } from "./process-runner.js";
import type { AgentRuntime, AgentTask, AgentResult } from "./runtime.js";

export type AssetRequest = { id: string; prompt: string };
export function normalizeAssetRequests(items: Array<{ id?: string; prompt?: string }>): AssetRequest[] {
  if (!items.length) throw new Error("Planning must request at least one CLI-generated image.");
  const requests = items.map((item, i) => ({ id: String(item.id || `asset-${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 60), prompt: String(item.prompt || "").trim() }));
  if (requests.some((item) => !item.prompt)) throw new Error("Asset prompt must not be empty.");
  if (new Set(requests.map((item) => item.id)).size !== requests.length) throw new Error("Asset request IDs must be unique.");
  return requests;
}

// Validate the actual files and CLI's provenance manifest, not a claimed PASS string.
// The provider is deliberately labelled cli-imagegen-reported; image origin is also
// retained in the CLI event log and inspected by the original game audit workflow.
export async function validateCliAssets(workspace: string, requests: AssetRequest[], expectedProvider = "cli-imagegen") {
  const root = await realpath(workspace);
  const assetsRoot = await realpath(path.join(root, "assets"));
  if (!isWithin(root, assetsRoot)) throw new Error("Asset directory escapes the game workspace.");
  const manifest = JSON.parse(await readFile(path.join(root, "reports", "asset-generation.json"), "utf8"));
  const manifestProvider = expectedProvider === "codex-imagegen" ? "cli-imagegen" : expectedProvider;
  if (manifest.provider !== manifestProvider || !Array.isArray(manifest.assets)) throw new Error(`${expectedProvider} must save reports/asset-generation.json with image generation provenance.`);
  const results = [];
  for (const request of requests) {
    const matches = manifest.assets.filter((item: Record<string, unknown>) => item.id === request.id);
    if (matches.length !== 1) throw new Error(`Asset manifest missing or duplicated: ${request.id}`);
    const entry = matches[0];
    const expectedTool = expectedProvider === "skills-image2" ? "skills-image2" : "image_gen";
    if (entry.tool !== expectedTool || entry.prompt !== request.prompt || typeof entry.path !== "string" || !entry.path.startsWith("assets/") || entry.path.includes("\\") || path.isAbsolute(entry.path)) throw new Error(`Invalid image generation record: ${request.id}`);
    const target = await realpath(path.resolve(root, entry.path));
    if (!isWithin(assetsRoot, target)) throw new Error(`Asset path escapes this game's assets directory: ${request.id}`);
    const file = await stat(target);
    if (!file.isFile() || file.size < 64 || file.size > 50 * 1024 * 1024) throw new Error(`Invalid image file size: ${request.id}`);
    const imageBytes = await readFile(target);
    const metadata = await sharp(imageBytes, { limitInputPixels: 50_000_000 }).metadata();
    if (!["png", "jpeg", "webp"].includes(metadata.format || "") || !metadata.width || !metadata.height) throw new Error(`Asset is not a supported raster image: ${request.id}`);
    await sharp(imageBytes, { limitInputPixels: 50_000_000, failOn: "warning" }).stats();
    results.push({ assetId: request.id, prompt: request.prompt, path: target, provider: expectedProvider === "cli-imagegen" ? "cli-imagegen-reported" : expectedProvider, status: "generated" as const });
  }
  return results;
}
function isWithin(root: string, target: string) { const relative = path.relative(root, target); return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); }

export async function generateCliAssets(runtime: AgentRuntime, task: AgentTask, requests: AssetRequest[]) {
  if (runtime.simulation) throw new Error("Simulation cannot generate production image assets.");
  await mkdir(path.join(task.workspace, "assets"), { recursive: true });
  await mkdir(path.join(task.workspace, "reports"), { recursive: true });
  await writeFile(path.join(task.workspace, "reports", "asset-requests.json"), JSON.stringify(requests, null, 2));
  const settings = Object.fromEntries((await prisma.setting.findMany({ where: { key: { in: ["assetProvider", "image2BaseUrl", "image2Model", "image2ApiKey"] } } })).map((row) => [row.key, row.value]));
  const assetProvider = task.assetProvider ?? String(settings.assetProvider || "codex-imagegen");
  if (!new Set(["codex-imagegen", "skills-image2"]).has(assetProvider)) throw new Error(`Unsupported image provider: ${assetProvider}`);
  const dbProvider = assetProvider === "codex-imagegen" ? "codex-imagegen" : "skills-image2";
  const records = await Promise.all(requests.map((request) => prisma.assetGeneration.create({ data: { taskId: task.taskId, assetId: request.id, prompt: request.prompt, provider: dbProvider, status: "pending" } })));
  try {
    let result: AgentResult;
    let assets: Awaited<ReturnType<typeof validateCliAssets>>;
    if (assetProvider === "skills-image2") {
      result = await generateSkillsImage2Assets(task, requests, settings);
      assets = await validateCliAssets(task.workspace, requests, "skills-image2");
    } else {
      const providerRuntime = runtime.id === "codex-cli" ? runtime : await import("./runtime.js").then(({ createRuntime }) => createRuntime("codex-cli"));
      const separateCodexSession = runtime.id !== providerRuntime.id;
      const assetTask: AgentTask = {
        ...task,
        ...(separateCodexSession ? { taskId: `${task.taskId}:imagegen`, sessionId: undefined, onSessionId: undefined, onEvent: undefined } : {}),
        stage: "assets", assetRequests: requests, assetProvider: "codex-imagegen",
      };
      const sessionId = await providerRuntime.createSession(assetTask);
      const codexResult = await providerRuntime.executeTask(assetTask, sessionId);
      if (codexResult.output.includes("Image generation is not enabled for this group")) throw new Error("Codex 内置 ImageGen 当前提供方未开通（HTTP 403）；请切换图像提供方或更换 Codex 账户配置。");
      if (codexResult.exitCode !== 0 || !codexResult.sessionId) throw new Error(`Codex ImageGen failed: ${codexResult.output.slice(-4000)}`);
      assets = await validateCliAssets(task.workspace, requests, "codex-imagegen");
      result = { ...codexResult, mode: "codex-imagegen", sessionId: task.sessionId || codexResult.sessionId };
    }
    for (let index = 0; index < assets.length; index++) await prisma.assetGeneration.update({ where: { id: records[index]!.id }, data: { status: "generated", outputPath: assets[index]!.path } });
    return { assets, result };
  } catch (error) {
    await prisma.assetGeneration.updateMany({ where: { id: { in: records.map((record) => record.id) } }, data: { status: "failed", error: error instanceof Error ? error.message : String(error) } });
    throw error;
  }
}

async function generateSkillsImage2Assets(task: AgentTask, requests: AssetRequest[], settings: Record<string, unknown>): Promise<AgentResult> {
  const baseUrl = String(settings.image2BaseUrl || "").trim();
  const model = String(settings.image2Model || "").trim();
  const apiKey = String(settings.image2ApiKey || "");
  if (!apiKey) throw new Error("skills-image2 缺少 API Key，请在设置页配置 API URL 和 API Key。");
  if (!baseUrl) throw new Error("skills-image2 缺少 API URL，请在设置页配置兼容的 Image API 地址。");
  if (!model) throw new Error("skills-image2 缺少模型名称，请在设置页填写网关支持的图像模型。");
  let parsed: URL;
  try { parsed = new URL(baseUrl); } catch { throw new Error("skills-image2 API URL 无效。"); }
  const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if ((parsed.protocol !== "https:" && !localHttp) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("skills-image2 API URL 必须使用 HTTPS（localhost 可用 HTTP），且不能包含凭证、查询参数或片段。");

  const skillRoot = path.join(config.skillsRoot, "skills-image2", ".agents", "skills", "gpt-image-2");
  const modeScript = path.join(skillRoot, "scripts", "check-mode.js");
  const generationScript = path.join(skillRoot, "scripts", "generate.js");
  await readFile(path.join(skillRoot, "SKILL.md"), "utf8");
  await Promise.all([readFile(modeScript), readFile(generationScript)]);

  const reportsRoot = path.join(task.workspace, "reports");
  const executionRoot = await mkdtemp(path.join(reportsRoot, ".skills-image2-run-"));
  if (!isWithin(path.resolve(task.workspace), path.resolve(executionRoot))) throw new Error("Image skill execution directory escaped the game workspace.");
  const env: NodeJS.ProcessEnv = {
    ...cliInheritedEnvironment,
    OPENAI_API_KEY: apiKey,
    OPENAI_BASE_URL: baseUrl.replace(/\/$/, ""),
    OPENAI_IMAGE_MODEL: model,
    ENABLE_GARDEN_IMAGEGEN: "1",
    HOME: executionRoot,
    USERPROFILE: executionRoot,
  };
  try {
    const mode = await runLocalProcess(process.execPath, [modeScript, "--json"], executionRoot, 15_000, env);
    if (mode.code !== 0) throw new Error(`skills-image2 模式检测失败：${mode.output.slice(-2000)}`);
    let modeResult: Record<string, unknown>;
    try { modeResult = JSON.parse(mode.output.trim()); } catch { throw new Error("skills-image2 模式检测未返回有效 JSON。"); }
    if (modeResult.mode !== "A" || modeResult.has_api_key !== true || modeResult.base_url !== env.OPENAI_BASE_URL || modeResult.model !== model) throw new Error("skills-image2 未进入严格 Mode A，拒绝继续，以免回退到其他图像生成方式。");

    const generatedEntries: Array<{ id: string; prompt: string; path: string; tool: string }> = [];
    for (const request of requests) {
      await acquireApiCall("skills-image2");
      const imagePath = path.join(task.workspace, "assets", `${request.id}.png`);
      const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
      const promptPath = path.join(task.workspace, "garden-gpt-image-2", "prompt", `${request.id}-${stamp}.md`);
      const generated = await runLocalProcess(process.execPath, [generationScript, "--prompt", request.prompt, "--image", imagePath, "--prompt-output", promptPath, "--model", model], executionRoot, config.agentTimeoutMs, env);
      if (generated.code !== 0) throw new Error(`skills-image2 图片生成失败（${request.id}）：${generated.output.slice(-4000)}`);
      generatedEntries.push({ id: request.id, prompt: request.prompt, path: `assets/${request.id}.png`, tool: "skills-image2" });
    }
    const manifestPath = path.join(task.workspace, "reports", "asset-generation.json");
    let previous: { provider?: string; assets?: Array<Record<string, unknown>> } = {};
    try { previous = JSON.parse(await readFile(manifestPath, "utf8")); } catch { /* The first skills-image2 run has no prior manifest. */ }
    const retained = Array.isArray(previous.assets) ? previous.assets.filter((item) => !requests.some((request) => request.id === item.id)) : [];
    await writeFile(manifestPath, JSON.stringify({ provider: "skills-image2", assets: [...retained, ...generatedEntries] }, null, 2), "utf8");
    return {
      sessionId: task.sessionId || "",
      mode: "skills-image2",
      exitCode: 0,
      output: `skills-image2 Mode A generated ${generatedEntries.length} image(s) with configured endpoint and model ${model}.`,
      events: generatedEntries.map((entry) => ({ type: "image_generation", toolName: "skills-image2", text: `${entry.id}: ${entry.path}`, status: "completed", at: new Date().toISOString() })),
    };
  } finally {
    await rm(executionRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}
