# 给其他 AI / Coding Agent 的接入方式

## 支持 `SKILL.md` 的 Agent

直接把整个目录作为一个 Skill 导入，入口是 `SKILL.md`。

## 只支持仓库级指令的 Agent

让它读取：

1. `AGENTS.md` 或 `CLAUDE.md`
2. `SKILL.md`
3. `references/platform/`

然后再给具体任务，例如：

> 根据 H5Game Production Skill 设计并实现一款新的竖屏 H5 游戏。不要复制 Cloudrail；先输出一页方案，通过质量门槛后再生成素材与代码，最后运行完整 QA。

## 无法执行脚本的对话式 AI

仍可复用 `SKILL.md` 和 `references/workflow/` 作为流程规范；但它必须明确说明哪些审核没有实际执行，不能把“阅读规则”说成“已跑测试”。
