# H5Game Production Skill v1.0

这是一个给其他 AI / Coding Agent 复用的 H5 移动游戏生产 Skill。它把本次 Cloudrail-Dispatch 的方法拆成：选题与玩法设计、2.5D Q 版美术生产、Canvas 实现、平台 API 接入、静态审核、浏览器冒烟测试、资源优化与最终 ZIP 打包。

## 快速开始

1. 让 Agent 先读取 `SKILL.md`。
2. 再读取 `references/platform/` 中的规则文件。
3. 用脚手架生成项目：
   `python scripts/scaffold_game.py --name My-Game --output ./work`
4. 完成玩法与素材后运行：
   `python scripts/run_full_qa.py ./work/My-Game`
5. 批量提交时运行：
   `python scripts/build_batch_zip.py --developer-code AB --date 20260920 --batch 1 --output ./dist ./work/My-Game`

## 依赖

核心审核/打包脚本只依赖 Python 3 标准库。以下功能为可选：

- `Pillow`：素材切图、PNG/JPEG 优化、脚手架生成占位图。
- `playwright`：浏览器冒烟测试。
- `node`：JavaScript 语法检查。
- `ffprobe`：预览视频参数检查。

安装可选 Python 依赖：

```bash
pip install -r scripts/requirements.txt
playwright install chromium
```

## 目录说明

- `SKILL.md`：核心 Agent 指令。
- `references/platform/`：用户提供的官方/审核依据原件。
- `references/workflow/`：开发方法、架构、美术和审核方法。
- `scripts/`：可执行工具。
- `templates/`：可复用的最小 H5 项目。
- `examples/`：Cloudrail-Dispatch 成品和源美术示例。
- `checklists/`：人工验收清单。

## 重要说明

`打包审核.md` 提到了优先级更高的 `creator-packaging-report.docx` 和原始版 docx，但它们不在本次用户提供的文件集合中。因此本 Skill 不伪造这两个文件；未来如果拿到，应按 `打包审核.md` 中规定的优先级重新核对规则。
