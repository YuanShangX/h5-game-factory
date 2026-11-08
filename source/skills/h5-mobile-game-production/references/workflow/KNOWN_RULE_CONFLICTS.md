# 已知规则冲突与处理

1. **单游戏体积**：旧材料出现 4/5/10MB 口径；当前审核摘要记录 2026-09-16 用户确认更新为“主包（不含 cover）<=20MB”。按 20MB 执行。
2. **入口文件拼写**：PDF 一处写 `index.htlm`；审核摘要明确解释为原文拼写问题，按 `index.html` 执行。
3. **更高优先级 docx 未随本 Skill 提供**：`打包审核.md` 提到 `creator-packaging-report.docx` 及 original 版本，但本次输入中没有这些文件。未来拿到后必须重新比对。
4. **实现细节 vs 结果要求**：不能仅因为没有 DPR、Pointer Events、CSS safe-area env、game_config.js 镜像等实现细节就判失败；只看硬性结果是否满足。
