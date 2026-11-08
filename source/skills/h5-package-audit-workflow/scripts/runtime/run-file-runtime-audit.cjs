const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (firstError) {
  try {
    ({ chromium } = require('playwright-core'));
  } catch (secondError) {
    console.error('Playwright is required. Install it in the project or provide it through the workspace runtime.');
    process.exit(2);
  }
}

const [rootArg, outputArg, startRaw = '0', countRaw = '9999', gameListRaw] = process.argv.slice(2);
if (!rootArg || !outputArg) {
  console.error('Usage: node run-file-runtime-audit.cjs <batch-root> <output.json> [start] [count] [game-list.txt|comma-list]');
  process.exit(2);
}

const root = path.resolve(rootArg);
const output = path.resolve(outputArg);
const start = Number(startRaw);
const count = Number(countRaw);
const edgeCandidates = [
  process.env.H5_EDGE_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const executablePath = edgeCandidates.find((candidate) => fs.existsSync(candidate));

function listedGames() {
  if (gameListRaw) {
    if (fs.existsSync(gameListRaw)) {
      return fs.readFileSync(gameListRaw, 'utf8')
        .split(/\r?\n/).map((name) => name.replace(/^\uFEFF/, '').trim()).filter(Boolean);
    }
    return gameListRaw.split(',').map((name) => name.trim()).filter(Boolean);
  }
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'index.html')))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

async function main() {
  const launchOptions = { headless: true, args: ['--allow-file-access-from-files', '--disable-web-security'] };
  if (executablePath) launchOptions.executablePath = executablePath;
  const browser = await chromium.launch(launchOptions);
  const results = [];
  for (const name of listedGames().slice(start, start + count)) {
    const indexPath = path.join(root, name, 'index.html');
    const result = {
      game: name,
      url: pathToFileURL(indexPath).href,
      navigationError: null,
      pageErrors: [],
      consoleErrors: [],
      failedRequests: [],
      badResponses: [],
      visible: false
    };
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    page.on('pageerror', (error) => result.pageErrors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') result.consoleErrors.push(message.text()); });
    page.on('requestfailed', (request) => result.failedRequests.push(`${request.url()} :: ${request.failure()?.errorText || 'failed'}`));
    page.on('response', (response) => { if (response.status() >= 400) result.badResponses.push(`${response.status()} ${response.url()}`); });
    try {
      await page.goto(result.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(3500);
      result.visible = await page.locator('body').evaluate((body) => {
        const style = getComputedStyle(body);
        const surface = document.querySelector('canvas, svg, img, button');
        const surfaceVisible = surface && (surface.getBoundingClientRect().width > 0 || (surface instanceof HTMLCanvasElement && surface.width > 0));
        return style.display !== 'none' && (body.innerText.trim().length > 0 || surfaceVisible);
      });
    } catch (error) {
      result.navigationError = error.message;
    } finally {
      await page.close();
    }
    result.pass = !result.navigationError && result.visible && result.pageErrors.length === 0 && result.consoleErrors.length === 0 && result.failedRequests.length === 0 && result.badResponses.length === 0;
    results.push(result);
    console.log(`${name}: ${result.pass ? 'PASS' : 'FAIL'}`);
  }
  await browser.close();
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(results, null, 2), 'utf8');
  process.exit(results.some((result) => !result.pass) ? 2 : 0);
}

main().catch((error) => { console.error(error.stack || error.message); process.exit(1); });
