# Agent / Tool 兼容说明

本 Skill 不要求某个特定 AI 产品。

- 有图像生成工具：按 `PROMPT_LIBRARY.md` 生成 style anchor 和分类 sheet。
- 没有图像生成工具：让用户提供素材，或只输出可直接交给图像模型的 prompts；不要假装已经生成。
- 有浏览器自动化：运行真实交互冒烟测试。
- 没有浏览器自动化：至少执行静态审核、JS 语法检查并明确说明未做运行时测试。
- 有 ffmpeg/ffprobe：检查或生成 preview；没有则对 preview 参数输出 WARN。
- 有 Node：执行 JS `--check`；没有则输出 WARN，不要伪造语法通过。
