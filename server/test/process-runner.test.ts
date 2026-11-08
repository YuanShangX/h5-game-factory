import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runLocalProcess } from "../src/process-runner.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function temporaryRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "factory native build "));
  roots.push(root);
  return root;
}

describe("native build and audit process runner", () => {
  it("runs the installed npm with no shell interpolation in a path containing spaces", async () => {
    const root = await temporaryRoot();
    const result = await runLocalProcess("npm", ["--version"], root, 15_000);
    expect(result.code, result.output).toBe(0);
    expect(result.output.trim()).toMatch(/\d+\.\d+\.\d+/);
  });

  it("runs an actual npm build and preserves argument boundaries and game cwd", async () => {
    const root = await temporaryRoot();
    await writeFile(path.join(root, "package.json"), JSON.stringify({ private: true, scripts: { build: "node build.cjs" } }));
    await writeFile(path.join(root, "build.cjs"), "require('node:fs').writeFileSync('built.txt',process.cwd());");
    const built = await runLocalProcess("npm", ["run", "build", "--if-present"], root, 15_000);
    expect(built.code, built.output).toBe(0);
    expect(await readFile(path.join(root, "built.txt"), "utf8")).toBe(root);
    const argument = "literal & echo bad ; $(example)";
    const executed = await runLocalProcess(process.execPath, ["-e", "process.stdout.write(process.argv[1])", argument], root, 5000);
    expect(executed.code).toBe(0);
    expect(executed.output).toBe(argument);
  });

  it("excludes platform .env additions, limits output, and reports failed tools", async () => {
    const root = await temporaryRoot();
    process.env.FACTORY_ONLY_TEST_SECRET = "platform-secret-should-not-inherit";
    try {
      const result = await runLocalProcess(process.execPath, ["-e", "process.stdout.write(String(process.env.FACTORY_ONLY_TEST_SECRET)); process.stdout.write('x'.repeat(40000)); process.exitCode=7;"], root, 5000);
      expect(result.code).toBe(7);
      expect(result.output.length).toBeLessThanOrEqual(30_000);
      expect(result.output).not.toContain("platform-secret-should-not-inherit");
      const inherited = await runLocalProcess(process.execPath, ["-e", "process.stdout.write(String(process.env.FACTORY_ONLY_TEST_SECRET))"], root, 5000);
      expect(inherited.output).toBe("undefined");
    } finally { delete process.env.FACTORY_ONLY_TEST_SECRET; }
    const missing = await runLocalProcess(path.join(root, "missing-tool.exe"), [], root, 5000);
    expect(missing.code).toBe(127);
  });

  it("times out the entire subprocess tree", async () => {
    const root = await temporaryRoot();
    const parent = path.join(root, "parent.cjs");
    await writeFile(parent, `require('node:child_process').spawn(process.execPath,['-e',"setInterval(()=>require('node:fs').writeFileSync('child-heartbeat.txt',String(Date.now())),50);setTimeout(()=>process.exit(0),10000)"],{stdio:'inherit'});setInterval(()=>{},1000);`);
    const result = await runLocalProcess(process.execPath, [parent], root, 500);
    expect(result.code).toBe(124);
    expect(result.output).toMatch(/timed out/);
    // taskkill startup can take over a second on Windows. Check that descendants
    // have actually stopped when the runner returns, not tool-launch latency.
    const heartbeatPath = path.join(root, "child-heartbeat.txt");
    const stoppedHeartbeat = await readFile(heartbeatPath, "utf8").catch(() => "not-started");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await readFile(heartbeatPath, "utf8").catch(() => "not-started")).toBe(stoppedHeartbeat);
  });
});
