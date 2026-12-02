import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Queue, QueueEvents, Worker } from "bullmq";
import { inspectGlbBuffer } from "./assets-3d-library.js";
import { bridgeRedis } from "./cli-bridge/connection.js";
import { resolveBridgeWorkspace } from "./cli-bridge/workspace.js";
import { cliInheritedEnvironment, config } from "./config.js";
import { runLocalProcess } from "./process-runner.js";

export const HOST_MEDIA_QUEUE = "h5-host-media";

export type BlenderProbeStatus = {
  available: boolean;
  executable?: string;
  version?: string;
  reason?: string;
};

export type HostMediaJobData =
  | {
      kind: "image-generate";
      baseUrl: string;
      apiKey: string;
      model: string;
      workspaceRelative: string;
      requests: Array<{ id: string; role?: string; prompt: string }>;
      timeoutMs?: number;
    }
  | {
      kind: "image-test";
      baseUrl: string;
      apiKey: string;
      model: string;
    }
  | {
      kind: "blender-export";
      blenderPath?: string;
      workspaceRelative: string;
      scriptRelative: string;
      outputRelative: string;
      timeoutMs?: number;
    };

export type HostMediaJobResult = {
  ok: boolean;
  message: string;
  files?: Array<{ id: string; relativePath: string; bytes: number }>;
  glbStats?: { animations: string[]; triangleCount: number; bytes: number };
};

export async function detectLocalBlender(configuredPath?: string, env: NodeJS.ProcessEnv = cliInheritedEnvironment): Promise<BlenderProbeStatus> {
  const candidates: string[] = [];
  const explicit = (configuredPath || env.BLENDER_PATH || config.blenderPath || "").trim();
  if (explicit) candidates.push(explicit);

  if (process.platform === "win32") {
    const pfRoots = ["C:\\Program Files\\Blender Foundation", "D:\\Program Files\\Blender Foundation", "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender"];
    for (const root of pfRoots) {
      if (!existsSync(root)) continue;
      if (existsSync(path.join(root, "blender.exe"))) candidates.push(path.join(root, "blender.exe"));
      const subdirs = await readdir(root, { withFileTypes: true }).catch(() => []);
      subdirs
        .filter((d) => d.isDirectory() && /^blender/i.test(d.name))
        .sort((a, b) => b.name.localeCompare(a.name))
        .forEach((d) => {
          const exe = path.join(root, d.name, "blender.exe");
          if (existsSync(exe)) candidates.push(exe);
        });
    }
    candidates.push("blender.exe");
  } else {
    candidates.push("blender");
  }

  for (const exe of candidates) {
    try {
      const res = await runLocalProcess(exe, ["--version"], config.projectRoot, 8_000, env);
      if (res.code === 0 && /Blender\s+\d+\.\d+/i.test(res.output)) {
        const firstLine = res.output.split(/\r?\n/, 1)[0]?.trim() || "Blender";
        return { available: true, executable: exe, version: firstLine };
      }
    } catch {
      // Try next candidate
    }
  }
  return {
    available: false,
    reason: explicit ? `未能在指定路径执行 Blender：${explicit}` : "本机默认目录未检测到 Blender（可在设置页指定 blender.exe 路径，未配置时 3D 游戏使用模型库 + Three.js 预制件）。",
  };
}

export async function callCompatibleImageApiBuffer(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size?: string;
  timeoutMs?: number;
}): Promise<Buffer> {
  const cleanBase = options.baseUrl.trim().replace(/\/+$/, "");
  const endpoint = cleanBase.endsWith("/images/generations") ? cleanBase : `${cleanBase}/images/generations`;
  const body: Record<string, unknown> = {
    model: options.model.trim(),
    prompt: options.prompt,
    n: 1,
    size: options.size || "1024x1024",
  };

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.apiKey.trim()}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
  });

  const rawText = await response.text();
  if (!response.ok) {
    let detail = rawText.slice(0, 600);
    try {
      const parsed = JSON.parse(rawText) as { error?: { message?: string } | string; message?: string };
      if (typeof parsed.error === "object" && parsed.error?.message) detail = parsed.error.message;
      else if (typeof parsed.error === "string") detail = parsed.error;
      else if (parsed.message) detail = parsed.message;
    } catch { /* use raw slice */ }
    throw new Error(`Image API HTTP ${response.status}: ${detail}`);
  }

  const payload = JSON.parse(rawText) as { data?: Array<{ b64_json?: string; url?: string }> };
  const first = payload.data?.[0];
  if (!first) throw new Error("Image API 返回成功状态，但 data 数组为空。");
  if (first.b64_json) {
    return Buffer.from(first.b64_json, "base64");
  }
  if (first.url) {
    const imgRes = await fetch(first.url, { signal: AbortSignal.timeout(60_000) });
    if (!imgRes.ok) throw new Error(`下载生成的图片 URL 失败（HTTP ${imgRes.status}）`);
    return Buffer.from(await imgRes.arrayBuffer());
  }
  throw new Error("Image API 未返回 b64_json 或 url 字段。");
}

export async function executeHostMediaLocal(
  jobData: HostMediaJobData,
  productionRoot = config.productionRoot,
  env: NodeJS.ProcessEnv = cliInheritedEnvironment,
): Promise<HostMediaJobResult> {
  if (jobData.kind === "image-test") {
    const buf = await callCompatibleImageApiBuffer({
      baseUrl: jobData.baseUrl,
      apiKey: jobData.apiKey,
      model: jobData.model,
      prompt: "Minimal flat blue rounded square game icon emblem on white background, no text",
      size: "1024x1024",
      timeoutMs: 60_000,
    });
    if (buf.length < 128) throw new Error("测试返回的图像字节过小，不是有效图片。");
    return {
      ok: true,
      message: `生图接口连通成功（模型 ${jobData.model}，返回 ${Math.round(buf.length / 1024)} KB 真实图片数据）。`,
    };
  }

  if (jobData.kind === "image-generate") {
    const workspace = await resolveBridgeWorkspace(productionRoot, jobData.workspaceRelative);
    const rawDir = path.join(workspace, "work", "raw-assets");
    await mkdir(rawDir, { recursive: true });
    const maxConcurrency = Math.min(4, Math.max(1, jobData.requests.length));
    const results = new Array<{ id: string; relativePath: string; bytes: number }>(jobData.requests.length);
    let cursor = 0;

    const runWorker = async () => {
      while (cursor < jobData.requests.length) {
        const index = cursor++;
        const req = jobData.requests[index]!;
        const size = req.role === "poster" ? "1024x1536" : "1024x1024";
        let buf: Buffer;
        try {
          buf = await callCompatibleImageApiBuffer({
            baseUrl: jobData.baseUrl,
            apiKey: jobData.apiKey,
            model: jobData.model,
            prompt: req.prompt,
            size,
            timeoutMs: jobData.timeoutMs ?? 150_000,
          });
        } catch (err) {
          // Retry once with standard 1024x1024 if gateway rejected portrait dimensions
          if (size !== "1024x1024") {
            buf = await callCompatibleImageApiBuffer({
              baseUrl: jobData.baseUrl,
              apiKey: jobData.apiKey,
              model: jobData.model,
              prompt: req.prompt,
              size: "1024x1024",
              timeoutMs: jobData.timeoutMs ?? 150_000,
            });
          } else {
            throw err;
          }
        }
        const rel = `work/raw-assets/${req.id}.png`;
        const abs = path.join(workspace, ...rel.split("/"));
        await writeFile(abs, buf);
        results[index] = { id: req.id, relativePath: rel, bytes: buf.length };
      }
    };

    await Promise.all(Array.from({ length: maxConcurrency }, () => runWorker()));
    return { ok: true, message: `Generated ${results.length} image(s) in parallel on host.`, files: results };
  }

  // kind === "blender-export"
  const workspace = await resolveBridgeWorkspace(productionRoot, jobData.workspaceRelative);
  const cleanScriptRel = jobData.scriptRelative.replaceAll("\\", "/").replace(/^\/+/, "");
  const cleanOutRel = jobData.outputRelative.replaceAll("\\", "/").replace(/^\/+/, "");
  if (cleanScriptRel.includes("..") || cleanOutRel.includes("..") || !cleanOutRel.endsWith(".glb")) {
    throw new Error("Invalid Blender script or GLB output relative path.");
  }
  const scriptAbs = path.resolve(workspace, ...cleanScriptRel.split("/"));
  const outAbs = path.resolve(workspace, ...cleanOutRel.split("/"));
  if (!scriptAbs.startsWith(workspace + path.sep) || !outAbs.startsWith(workspace + path.sep)) {
    throw new Error("Blender file path escapes task workspace.");
  }
  const probe = await detectLocalBlender(jobData.blenderPath, env);
  if (!probe.available || !probe.executable) {
    throw new Error(probe.reason || "Host Blender CLI is not available.");
  }
  await mkdir(path.dirname(outAbs), { recursive: true });
  const run = await runLocalProcess(
    probe.executable,
    ["--background", "--factory-startup", "--python", scriptAbs, "--", outAbs],
    workspace,
    jobData.timeoutMs ?? 120_000,
    env,
  );
  if (run.code !== 0) {
    throw new Error(`Blender script exited with code ${run.code}: ${run.output.slice(-2000)}`);
  }
  const info = await stat(outAbs).catch(() => null);
  if (!info || !info.isFile() || info.size < 64) {
    throw new Error(`Blender finished without creating a valid GLB at ${cleanOutRel}`);
  }
  if (info.size > 5 * 1024 * 1024) {
    throw new Error(`Exported GLB exceeds 5 MB per-asset budget (${Math.round(info.size / 1024)} KB): ${cleanOutRel}`);
  }
  const glbBytes = await readFile(outAbs);
  const inspected = inspectGlbBuffer(glbBytes);
  if (!inspected.valid) {
    throw new Error(`Exported file is not a valid glTF 2.0 binary (.glb): ${cleanOutRel}`);
  }
  return {
    ok: true,
    message: `Exported ${cleanOutRel} via ${probe.version}`,
    glbStats: {
      animations: inspected.animations,
      triangleCount: inspected.triangleCount,
      bytes: info.size,
    },
  };
}

export function startHostMediaWorker(redisUrl: string, productionRoot: string, env: NodeJS.ProcessEnv = cliInheritedEnvironment) {
  const connection = bridgeRedis(redisUrl, true);
  const worker = new Worker<HostMediaJobData, HostMediaJobResult>(
    HOST_MEDIA_QUEUE,
    async (job) => executeHostMediaLocal(job.data, productionRoot, env),
    { connection, concurrency: 2, lockDuration: 180_000 },
  );
  worker.on("error", (err) => console.error("host media worker error", err.message));
  return {
    async close() {
      await worker.close();
      connection.disconnect();
    },
  };
}

export async function dispatchHostMedia(jobData: HostMediaJobData, redisUrl = config.redisUrl): Promise<HostMediaJobResult> {
  if (config.agentExecutionMode !== "host-bridge") {
    return executeHostMediaLocal(jobData, config.productionRoot, cliInheritedEnvironment);
  }
  const conn = bridgeRedis(redisUrl);
  const eventsConn = bridgeRedis(redisUrl, true);
  const queue = new Queue<HostMediaJobData, HostMediaJobResult>(HOST_MEDIA_QUEUE, { connection: conn });
  const queueEvents = new QueueEvents(HOST_MEDIA_QUEUE, { connection: eventsConn });
  await queueEvents.waitUntilReady();
  try {
    const job = await queue.add(jobData.kind, jobData, {
      jobId: `media-${jobData.kind}-${randomUUID()}`,
      attempts: 1,
      removeOnComplete: { age: 3600, count: 200 },
      removeOnFail: { age: 7200, count: 200 },
    });
    return await job.waitUntilFinished(queueEvents, 240_000);
  } finally {
    await queueEvents.close().catch(() => undefined);
    await queue.close().catch(() => undefined);
    eventsConn.disconnect();
    conn.disconnect();
  }
}
