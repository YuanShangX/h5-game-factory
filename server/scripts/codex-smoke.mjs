import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectRoot } from '../../scripts/local-tools.mjs';
import { hybridConfiguration } from '../../scripts/hybrid-tools.mjs';
import { probeSdk, runSdk } from '../dist/sdk/runner.js';

// Official SDK through the production host runner. No dotenv loading, replacement
// CODEX_HOME, provider overrides, custom exec flags or batch allocation.
const { values } = hybridConfiguration();
const reportPath = path.join(projectRoot, 'logs', 'sdk-codex-smoke.json');
const workspace = path.join(projectRoot, 'logs', `sdk-codex-smoke-${randomUUID()}`);
const report = {
  test: 'real official Codex SDK new session, filesystem action and exact-session resume',
  sdk: '@openai/codex-sdk', authentication: 'inherited local CLI configuration',
  model: values.AGENT_MODEL || 'inherited', reasoningEffort: values.AGENT_REASONING_EFFORT || 'inherited',
  workspace, results: [],
};
await mkdir(workspace, { recursive: true });
try {
  const probe = await probeSdk('codex-cli', values.CODEX_CLI_PATH || undefined, { ...process.env });
  report.executable = probe.executable;
  report.version = probe.version;
  report.catalog = { source: probe.catalogSource, models: probe.models.map(model => model.id), error: probe.catalogError };
  if (!probe.available) throw new Error(probe.reason || 'Existing local Codex executable unavailable');
  let sessionId;
  for (const stage of ['new', 'resume']) {
    const marker = stage === 'new' ? 'FACTORY_SDK_NEW_OK' : 'FACTORY_SDK_RESUME_OK';
    const eventTypes = new Set();
    const result = await runSdk('codex-cli', {
      taskId: `smoke-${randomUUID()}`, workspace, sessionId,
      executablePath: values.CODEX_CLI_PATH || undefined,
      model: values.AGENT_MODEL || undefined, reasoningEffort: values.AGENT_REASONING_EFFORT || undefined,
      timeoutMs: 120000, env: { ...process.env },
      onEvent: event => { eventTypes.add(event.type); },
      prompt: stage === 'new'
        ? `In this working directory, create smoke.txt containing exactly FACTORY_SDK_NEW_OK followed by a newline. Do not inspect unrelated files or use network tools. Then reply with exactly ${marker}.`
        : `Continue this same session. Read smoke.txt and append FACTORY_SDK_RESUME_OK on its own line, preserving the previous line. Do not inspect unrelated files or use network tools. Then reply with exactly ${marker}.`,
    });
    const content = await readFile(path.join(workspace, 'smoke.txt'), 'utf8').catch(() => '');
    const fileVerified = content.includes('FACTORY_SDK_NEW_OK') && (stage !== 'resume' || content.includes('FACTORY_SDK_RESUME_OK'));
    const sameSession = stage === 'new' || result.sessionId === sessionId;
    const passed = result.exitCode === 0 && result.completed && Boolean(result.sessionId) && result.output.includes(marker) && fileVerified && sameSession;
    report.results.push({ stage, passed, fileVerified, sameSession, exitCode: result.exitCode, sessionId: result.sessionId, eventTypes: [...eventTypes], usage: result.usage, error: safe(result.error) });
    if (!passed) break;
    sessionId = result.sessionId;
  }
} catch (error) { report.error = safe(error.message); }
report.status = report.results.length === 2 && report.results.every(item => item.passed) ? 'PASSED' : 'FAILED';
report.at = new Date().toISOString();
await writeFile(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.status !== 'PASSED') process.exitCode = 1;

function safe(text) {
  if (!text) return undefined;
  let result = String(text).replace(/\bsk-[\w-]{8,}\b/g, '[REDACTED]');
  for (const [key, value] of Object.entries(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD/.test(key) && value && value.length >= 6) result = result.replaceAll(value, '[REDACTED]');
  return result.slice(-2000);
}
