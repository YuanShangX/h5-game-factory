const fs = require('fs');
const path = require('path');

function value(flag, fallback = '') {
  const index = process.argv.indexOf(flag);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const staticSummaryArg = value('--static-summary');
const staticDirArg = value('--static-dir');
const utf8Arg = value('--utf8-report');
if (!staticSummaryArg || !staticDirArg || !utf8Arg) {
  console.error('Usage: node build-repair-task.cjs --static-summary <summary.json> --static-dir <reports> --utf8-report <utf8.json> --output-items <items.json> --output-prompt <prompt.txt> --check-root <root>');
  process.exit(2);
}
const staticSummaryPath = path.resolve(staticSummaryArg);
const staticDir = path.resolve(staticDirArg);
const utf8Path = path.resolve(utf8Arg);
const itemsPath = path.resolve(value('--output-items', 'repair-items.json'));
const promptPath = path.resolve(value('--output-prompt', 'repair-prompt.txt'));
const checkRoot = value('--check-root', path.dirname(staticDir));

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

const summary = readJson(staticSummaryPath);
const utf8 = readJson(utf8Path);
const utf8Map = new Map(utf8.map((item) => [item.game, item]));
const rows = Array.isArray(summary.results) ? summary.results : [];
const items = rows.filter((row) => Number(row.failures) > 0).map((row) => {
  const reportPath = path.join(staticDir, `${String(row.game).replace(/[^A-Za-z0-9-]/g, '_')}.json`);
  const report = readJson(reportPath);
  return {
    game: row.game,
    failures: (report.failures || []).map((failure) => ({ id: failure.id, message: failure.message, details: failure.details ?? null })),
    warnings: (report.warnings || []).map((warning) => warning.id),
    utf8: utf8Map.get(row.game)?.issues || []
  };
});

const prompt = `修复工作目录：${checkRoot}

目标：逐个修复清单中的 ${items.length} 个项目。每修复一个项目，立即运行官方单游戏审核、UTF-8 乱码检查和 file:// 离线运行检查；三项全部通过后再处理下一个，直至清单完成。不要同时重写多个游戏。

详细逐项目失败报告：${itemsPath}

修改边界：只改对应项目自己的文件，不复制其他游戏内容；保留原有玩法、关卡、胜负条件、交互、视觉、音频和本地资源。不要通过创建空壳、复制图标或复制其他游戏来伪造通过。只修复报告中明确的问题，不顺手重构无关代码。

交付要求：根目录必须有唯一 index.html、manifest.json、icon.png、asset_map.json、game_config.json 和 cover/poster.jpg。目录名、manifest.name、已有 manifest.short_name 与 HTML title 必须统一为同一个只含 ASCII 字母、数字和连字符的正式英文名。所有 JSON 必须合法，资源路径必须真实存在，业务参数必须从 window.gameConfig.get() 读取，必须暴露 window.lib.getAsset、window.gameConfig.get/set 和 bridge.viewport.getSafeArea，并保留安全区 fallback。

清理禁止内容：测试、QA、截图、证据、审计输出、node_modules、嵌套 ZIP、源码映射、可执行文件、系统缓存和无关开发文件。主包（不含 cover）不超过 20MB（20,971,520 字节），poster 小于 500KB。不得新增禁止 API、明文网络请求或 cookie 写入。乱码只修正编码或损坏文本，不改正常英文文案。自动播放音频、navigator.vibrate 等浏览器策略必须捕获拒绝并静默降级。

修复后记录每个项目的实际改动文件、三项复核结果和剩余阻塞原因。`;

fs.mkdirSync(path.dirname(itemsPath), { recursive: true });
fs.mkdirSync(path.dirname(promptPath), { recursive: true });
fs.writeFileSync(itemsPath, JSON.stringify(items, null, 2), 'utf8');
fs.writeFileSync(promptPath, prompt, 'utf8');
console.log(JSON.stringify({ failedProjects: items.length, itemsPath, promptPath }, null, 2));
