const fs = require('fs');
const path = require('path');
const { TextDecoder } = require('util');

const [rootArg, outputArg] = process.argv.slice(2);
if (!rootArg || !outputArg) {
  console.error('Usage: node check-utf8-garbled.cjs <game-or-batch-root> <output.json>');
  process.exit(2);
}

const root = path.resolve(rootArg);
const output = path.resolve(outputArg);
const decoder = new TextDecoder('utf-8', { fatal: true });
const extensions = new Set(['.html', '.js', '.mjs', '.cjs', '.json', '.css', '.txt', '.md', '.svg']);
const replacement = String.fromCharCode(0xfffd);
const mojibake = /(?:\u00c2[\u0080-\u00bf]|\u00c3[\u0080-\u00bf]|\u00e2[\u0080-\u00bf]{2})/;

function gameRoots() {
  if (fs.existsSync(path.join(root, 'index.html'))) return [root];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => path.join(root, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

function scanGame(gameRoot) {
  const issues = [];
  function visit(dir) {
    for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
      if (child.name === 'node_modules' || child.name === '.git') continue;
      const full = path.join(dir, child.name);
      if (child.isDirectory()) visit(full);
      else if (extensions.has(path.extname(child.name).toLowerCase())) {
        const relative = path.relative(gameRoot, full).replaceAll('\\', '/');
        try {
          const text = decoder.decode(fs.readFileSync(full));
          if (text.includes(replacement)) issues.push(`replacement-char: ${relative}`);
          if (mojibake.test(text)) issues.push(`mojibake-pattern: ${relative}`);
        } catch (error) {
          issues.push(`invalid-utf8: ${relative}: ${error.message}`);
        }
      }
    }
  }
  visit(gameRoot);
  return { game: path.basename(gameRoot), pass: issues.length === 0, issues };
}

const results = gameRoots().map(scanGame);
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(results, null, 2), 'utf8');
for (const result of results.filter((item) => !item.pass)) {
  console.log(`${result.game}: ${result.issues.join(' | ')}`);
}
console.log(`Total=${results.length} Pass=${results.filter((item) => item.pass).length} Fail=${results.filter((item) => !item.pass).length}`);
process.exit(results.some((item) => !item.pass) ? 2 : 0);
