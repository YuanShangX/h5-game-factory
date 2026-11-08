import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { codexAdapter, registerCliAdapter } from "../src/cli/index.js";
import { cancelBridgeTask, executeBridge, getBridgeStatus } from "../src/cli-bridge/client.js";
import { startBridgeHost } from "../src/cli-bridge/host.js";
import { BRIDGE_QUEUE, type BridgeTask } from "../src/cli-bridge/types.js";

const redisUrl = process.env.CLI_BRIDGE_TEST_REDIS_URL;
// Explicit dedicated Redis database required; never flush or reuse production queue state.
describe.skipIf(!redisUrl)("CLI Bridge with real Redis/BullMQ and local fixture processes", () => {
  let root: string;
  let host: Awaited<ReturnType<typeof startBridgeHost>>;
  let redis: Redis;
  let ownsNamespace = false;
  const provider = "bridge-fixture-cli";
  beforeAll(async () => {
    const url = new URL(redisUrl!);
    if (!url.pathname || url.pathname === "/" || url.pathname === "/0") throw new Error("Bridge integration tests require a non-production Redis DB");
    redis = new Redis(redisUrl!, { maxRetriesPerRequest: 1 });
    const existing = [...await redis.keys("h5-cli-bridge:*"), ...await redis.keys(`bull:${BRIDGE_QUEUE}:*`)];
    if (existing.length) throw new Error("Dedicated Redis DB contains existing CLI Bridge state; refusing to change it");
    ownsNamespace = true;
    root = await mkdtemp(path.join(os.tmpdir(), "factory bridge integration "));
    await mkdir(path.join(root, "source"));
    const fixture = path.join(root, "fixture.mjs");
    await writeFile(fixture, `
      import fs from 'node:fs'; import {randomUUID} from 'node:crypto';
      let prompt='';process.stdin.on('data',chunk=>prompt+=chunk);
      process.stdin.on('end',()=>{
        const started=Date.now();const session=process.argv[2]||randomUUID();
        fs.writeFileSync('observed.json',JSON.stringify({cwd:process.cwd(),prompt}));
        console.log(JSON.stringify({type:'thread.started',thread_id:session}));
        if(prompt.includes('HANG')) {setInterval(()=>{},1000);return;}
        setTimeout(()=>{fs.writeFileSync('timing.json',JSON.stringify({started,finished:Date.now()}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:5}}));},650);
      });
    `);
    registerCliAdapter({ ...codexAdapter, id: provider, label: "Bridge fixture", executable: "fixture", buildArgs: (options) => [options.sessionId || ""] });
    host = await startBridgeHost({ redisUrl, productionRoot: path.join(root, "batches"), sourceRoot: path.join(root, "source"), providerCommands: { [provider]: { command: process.execPath, prefixArgs: [fixture], source: fixture } } });
  }, 20_000);

  afterAll(async () => {
    if (host) await host.close();
    if (ownsNamespace) {
      const queue = new Queue(BRIDGE_QUEUE, { connection: redis });
      await queue.obliterate({ force: true }); await queue.close();
      const keys = await redis.keys("h5-cli-bridge:*");
      if (keys.length) await redis.del(...keys);
    }
    if (redis) redis.disconnect();
    if (root) await rm(root, { recursive: true, force: true });
  }, 20_000);

  async function task(number: number, prompt = "Read /app/source/skills; write /app/batches/game") {
    const workspaceRelative = `.staging/Batch-test/Game-${number}`;
    await mkdir(path.join(root, "batches", workspaceRelative), { recursive: true });
    return { taskId: `bridge-game-${number}`, provider, workspaceRelative, operation: "develop", prompt, timeoutMs: 5000 } satisfies BridgeTask;
  }

  it("streams sessions, returns results and saves files with a global limit of three", async () => {
    const tasks = await Promise.all([1, 2, 3, 4, 5, 6].map((number) => task(number)));
    const sessions = new Map<string, string>();
    const results = await Promise.all(tasks.map((value) => executeBridge(value, { onSessionId: (id) => { sessions.set(value.taskId, id); } }, redisUrl)));
    expect(results.every((result) => result.completed && result.exitCode === 0)).toBe(true);
    expect(sessions.size).toBe(6);
    expect(new Set(sessions.values()).size).toBe(6);
    const timings: Array<{ at: number; delta: number }> = [];
    for (const value of tasks) {
      const workspace = path.join(root, "batches", value.workspaceRelative);
      const timing = JSON.parse(await readFile(path.join(workspace, "timing.json"), "utf8"));
      timings.push({ at: timing.started, delta: 1 }, { at: timing.finished, delta: -1 });
      const observed = JSON.parse(await readFile(path.join(workspace, "observed.json"), "utf8"));
      expect(observed.cwd).toBe(workspace);
      expect(observed.prompt).toContain(path.join(root, "source"));
      expect((await readdir(path.join(workspace, "reports", "sessions"))).some((file) => file.endsWith("-result.json"))).toBe(true);
    }
    let running = 0, maximum = 0;
    for (const entry of timings.sort((a, b) => a.at - b.at || a.delta - b.delta)) { running += entry.delta; maximum = Math.max(maximum, running); }
    expect(maximum).toBe(3);
    expect((await getBridgeStatus(provider, redisUrl)).available).toBe(true);
  }, 20_000);

  it("cancels a running local session through Redis without affecting another game", async () => {
    const payload = await task(7, "HANG");
    let signal!: () => void;
    const ready = new Promise<void>((resolve) => { signal = resolve; });
    const resultPromise = executeBridge(payload, { onSessionId: () => signal() }, redisUrl);
    await ready;
    expect(await cancelBridgeTask(payload.taskId, redisUrl)).toBe(true);
    const result = await resultPromise;
    expect(result.completed).toBe(false);
    expect(result.error).toMatch(/cancelled/);
    const healthy = await executeBridge(await task(8), {}, redisUrl);
    expect(healthy.completed).toBe(true);
  }, 15_000);

  it("reattaches a new client with its persisted session to the existing execution", async () => {
    const payload = await task(9);
    let signal!: (session: string) => void;
    const ready = new Promise<string>((resolve) => { signal = resolve; });
    const original = executeBridge(payload, { onSessionId: (id) => signal(id) }, redisUrl);
    const persistedSession = await ready;
    const recoveredSessions: string[] = [];
    const recovered = executeBridge({ ...payload, sessionId: persistedSession }, { onSessionId: (id) => { recoveredSessions.push(id); } }, redisUrl);
    const [a, b] = await Promise.all([original, recovered]);
    expect(a.sessionId).toBe(b.sessionId);
    expect(recoveredSessions).toEqual([persistedSession]);
    const reports = await readdir(path.join(root, "batches", payload.workspaceRelative, "reports", "sessions"));
    expect(reports.filter((file) => file.endsWith("-result.json"))).toHaveLength(1);
  }, 10_000);

  it("reuses a completed interactive turn after an API process restart without repeating the prompt", async () => {
    const payload = { ...(await task(11)), executionId: "turn-idempotent-11" };
    const first = await executeBridge(payload, {}, redisUrl);
    const timingPath = path.join(root, "batches", payload.workspaceRelative, "timing.json");
    const before = await readFile(timingPath, "utf8");
    const recovered: string[] = [];
    const second = await executeBridge(payload, { onSessionId: (id) => { recovered.push(id); } }, redisUrl);
    expect(second.sessionId).toBe(first.sessionId);
    expect(recovered).toEqual([first.sessionId]);
    expect(await readFile(timingPath, "utf8")).toBe(before);
  }, 10_000);

  it("rejects a stalled client persistence callback instead of blocking the workflow forever", async () => {
    const payload = { ...await task(10, "HANG"), timeoutMs: 700 };
    await expect(executeBridge(payload, { onSessionId: () => new Promise<void>(() => undefined) }, redisUrl)).rejects.toThrow(/callback persistence timed out/);
  }, 10_000);

  it("reports an offline host after clean shutdown", async () => {
    await host.close();
    host = undefined as any;
    const status = await getBridgeStatus(provider, redisUrl);
    expect(status.available).toBe(false);
  }, 10_000);
});
