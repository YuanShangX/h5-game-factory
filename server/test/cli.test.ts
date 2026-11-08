import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codexAdapter, getCliAdapter, registerCliAdapter, resolveCliFile, runCli, terminateCliTask, type CliAdapter, type CliRunOptions } from "../src/cli/index.js";

const roots: string[] = [];
const id = "12345678-1234-1234-1234-123456789abc";
const otherId = "22345678-1234-1234-1234-123456789abc";
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function fixture(script: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "factory cli "));
  roots.push(root);
  const entry = path.join(root, "fake-cli.mjs");
  await writeFile(entry, script);
  const options: CliRunOptions = {
    adapter: { ...codexAdapter, buildArgs: () => [] },
    command: { command: process.execPath, prefixArgs: [entry], source: entry },
    taskId: root, workspace: root, prompt: "prompt through stdin", timeoutMs: 5000,
  };
  return { root, options };
}
function events(session = id) {
  return `console.log(JSON.stringify({type:'thread.started',thread_id:'${session}'})); console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:17,output_tokens:3,cached_input_tokens:2}}));`;
}

describe("Codex adapter", () => {
  it("inherits model/auth/provider defaults and scopes new and resumed sessions explicitly", () => {
    const fresh = codexAdapter.buildArgs({ workspace: "D:\\game with spaces" });
    expect(fresh).toContain("workspace-write");
    expect(fresh).not.toContain("--model");
    expect(fresh.join(" ")).not.toMatch(/model_provider|base_url|CODEX_HOME|ignore-user-config|--last/);
    const resumed = codexAdapter.buildArgs({ workspace: "game", sessionId: id, model: "custom-gpt", reasoningEffort: "high" });
    expect(resumed.indexOf("--sandbox")).toBeLessThan(resumed.indexOf("resume"));
    expect(resumed.indexOf("--cd")).toBeLessThan(resumed.indexOf("resume"));
    expect(resumed).toContain('model_reasoning_effort="high"');
    expect(resumed.slice(-2)).toEqual([id, "-"]);
    expect(() => codexAdapter.buildArgs({ workspace: "game", sessionId: "--last" })).toThrow(/UUID/);
    expect(() => codexAdapter.buildArgs({ workspace: "game", reasoningEffort: "shell;command" })).toThrow();
  });

  it("resolves a Windows npm shim without invoking a shell", async () => {
    const { root } = await fixture("");
    const target = path.join(root, "node_modules", "@vendor", "cli", "bin.mjs");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "");
    const shim = path.join(root, "tool.ps1");
    await writeFile(shim, '& "node$exe" "$basedir/node_modules/@vendor/cli/bin.mjs" $args');
    const command = await resolveCliFile(shim);
    expect(command.command).toBe(process.execPath);
    expect(command.prefixArgs).toEqual([target]);
    await writeFile(shim, "Invoke-Expression $args");
    await expect(resolveCliFile(shim)).rejects.toThrow(/safely resolve/);
  });

  it("supports a second provider without Codex syntax in the process runner", async () => {
    const adapter: CliAdapter = {
      id: "fixture-cli", label: "Fixture", executable: "fixture", versionArgs: ["version"],
      capabilities: { resume: false, model: true, reasoningEffort: false, workspaceSandbox: false }, reasoningEfforts: [],
      buildArgs: () => [], parseEvent: (line) => line === "DONE" ? { sessionId: "fixture-session", completed: true } : undefined,
    };
    registerCliAdapter(adapter);
    const { options } = await fixture("console.log('DONE');");
    const result = await runCli({ ...options, adapter: getCliAdapter("fixture-cli") });
    expect(result.completed).toBe(true);
    expect(result.sessionId).toBe("fixture-session");
    await expect(runCli({ ...options, adapter, sessionId: "old" })).rejects.toThrow(/recovery/);
  });
});

describe("local CLI execution", () => {
  it("parses fragmented JSONL and unicode, preserves cwd/env/config, and persists session and usage", async () => {
    const { root, options } = await fixture(`
      import fs from 'node:fs';
      let prompt=''; process.stdin.on('data',chunk=>prompt+=chunk);
      process.stdin.on('end',()=>{
        fs.writeFileSync('observed.json',JSON.stringify({cwd:process.cwd(),home:process.env.CODEX_HOME,custom:process.env.CUSTOM_PROVIDER_VALUE,prompt}));
        const buffer=Buffer.from(JSON.stringify({type:'thread.started',thread_id:'${id}',note:'中文'})+'\\n');
        process.stdout.write(buffer.subarray(0,12)); setTimeout(()=>{
          process.stdout.write(buffer.subarray(12));
          process.stdout.write(JSON.stringify({type:'turn.completed',usage:{input_tokens:17,output_tokens:3}}));
        },10);
      });`);
    const configFile = path.join(root, "config.toml");
    await writeFile(configFile, "model_provider='existing-provider'");
    const saved: string[] = [];
    const logs: string[] = [];
    const result = await runCli({ ...options, env: { ...process.env, CODEX_HOME: root, CUSTOM_PROVIDER_VALUE: "preserved" }, onSessionId: async (session) => { saved.push(session); }, onEvent: (event) => { logs.push(event.text); } });
    expect(result.exitCode).toBe(0);
    expect(result.completed).toBe(true);
    expect(result.usage?.inputTokens).toBe(17);
    expect(saved).toEqual([id]);
    expect(logs.join(" ")).toContain("中文");
    expect(JSON.parse(await readFile(path.join(root, "observed.json"), "utf8"))).toEqual({ cwd: root, home: root, custom: "preserved", prompt: options.prompt });
    expect(await readFile(configFile, "utf8")).toBe("model_provider='existing-provider'");
  });

  it("rejects zero-exit incomplete turns, explicit failures and wrong resume identity", async () => {
    const empty = await fixture("console.log('ordinary output');");
    expect((await runCli(empty.options)).exitCode).toBe(1);
    const failed = await fixture(`console.log(JSON.stringify({type:'thread.started',thread_id:'${id}'})); console.log(JSON.stringify({type:'turn.failed',error:{message:'quota exhausted'}}));`);
    expect((await runCli(failed.options)).error).toBe("quota exhausted");
    const changed = await fixture(events(otherId));
    expect((await runCli({ ...changed.options, sessionId: id })).error).toMatch(/different session/);
  });

  it("bounds retained output/events and redacts inherited credentials", async () => {
    const { options } = await fixture(`for(let i=0;i<350;i++) console.log('sensitive-fixture-secret ' + 'x'.repeat(150)); ${events()}`);
    const result = await runCli({ ...options, env: { ...process.env, CUSTOM_API_KEY: "sensitive-fixture-secret" } });
    expect(result.output.length).toBeLessThanOrEqual(30_000);
    expect(result.events.length).toBeLessThanOrEqual(300);
    expect(result.output).not.toContain("sensitive-fixture-secret");
    expect(result.output).toContain("[REDACTED]");
  });

  it("enforces timeouts and cancellation, rejecting duplicate game execution", async () => {
    const first = await fixture(`setInterval(()=>{},1000);`);
    const timed = await runCli({ ...first.options, timeoutMs: 80 });
    expect(timed.error).toMatch(/timed out/);
    const second = await fixture(`console.log(JSON.stringify({type:'thread.started',thread_id:'${id}'})); setInterval(()=>{},1000);`);
    let notify!: () => void;
    const started = new Promise<void>((resolve) => { notify = resolve; });
    const running = runCli({ ...second.options, onSessionId: () => notify() });
    await started;
    await expect(runCli(second.options)).rejects.toThrow(/already running/);
    terminateCliTask(second.options.taskId);
    expect((await running).error).toMatch(/cancelled/);
  });

  it("fails a run when session persistence fails", async () => {
    const { options } = await fixture(events());
    const result = await runCli({ ...options, onSessionId: () => { throw new Error("database unavailable"); } });
    expect(result.exitCode).not.toBe(0);
    expect(result.error).toMatch(/persistence failed/);
  });

  it("applies the task deadline to a stalled persistence callback after CLI exit", async () => {
    const { options } = await fixture(events());
    const result = await runCli({ ...options, timeoutMs: 400, onSessionId: () => new Promise<void>(() => undefined) });
    expect(result.exitCode).not.toBe(0);
    expect(result.error).toMatch(/timed out/);
  });

  it("keeps simultaneous games in separate directories and sessions", async () => {
    const first = await fixture(`import fs from 'node:fs'; fs.writeFileSync('own-game.txt','first'); ${events(id)}`);
    const second = await fixture(`import fs from 'node:fs'; fs.writeFileSync('own-game.txt','second'); ${events(otherId)}`);
    const [a, b] = await Promise.all([runCli(first.options), runCli(second.options)]);
    expect(a.sessionId).toBe(id);
    expect(b.sessionId).toBe(otherId);
    expect(a.completed && b.completed).toBe(true);
    expect(await readFile(path.join(first.root, "own-game.txt"), "utf8")).toBe("first");
    expect(await readFile(path.join(second.root, "own-game.txt"), "utf8")).toBe("second");
  });

  it("reports executable start failure", async () => {
    const { options, root } = await fixture("");
    await expect(runCli({ ...options, command: { command: path.join(root, "absent.exe"), prefixArgs: [], source: "test" } })).rejects.toThrow();
  });
});
