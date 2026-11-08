# 源资料与生产规则分析

> 历史分析记录：原始 CSV / Skills 规则梳理仍保留供追溯。本文中关于托管 Agents API、独立 `CODEX_HOME`、VectorEcho URL/Key 和独立 ImageGen API 的选型与验证描述属于早期实现，已不适用于当前运行配置。当前架构为 Docker 平台 + 本机官方 SDK Runner，支持 Codex / Claude Code / Pi，素材由所选 Agent 的实际图像能力生成；请以 [当前运行说明](local-runtime.md) 和 [SDK 验证记录](sdk-validation.md) 为准。`source/` 原始资料未改动。

## 输入资料清单

`source/` 保存了原始输入的逐文件副本（共 148 个文件），不对其中的规则、代码或示例做改写：

- `source/ideas/创意玩法清单.csv`：创意台账。
- `source/prompts/Global-Prompt.md`：每个游戏开发任务的全局提示词。
- `source/skills/creative_game_allocator.py`：原子分配一个可用创意的 Python 工具。
- `source/skills/h5-mobile-game-production/`：游戏设计、素材、实现、QA 和产物要求。
- `source/skills/h5-package-audit-workflow/`：审核流程、静态检查器、浏览器 Harness、报告模板和官方材料副本。
- `source/references/Examples/ShamanBlocks/`：离线游戏参考样例。其 README 带有非商业使用限制；只作结构参考，不复制其代码、美术或成品内容。

## CSV 与创意分配器

CSV 使用 GB18030 编码，字段为 `序号`、`创意描述`、`调用次数`；原表有 717 条记录和 717 个唯一 ID，去除首尾空格后有 715 种不同描述，源文件盘点时有 57 行的 `调用次数` 精确为 `0`。两组重复描述当前都不构成重复的精确零候选：一组对应 ID 628（`0`）和 ID 653（`1`），另一组 ID 631 与 654 均为 `1`。因此文档中的“717 个创意”指源 CSV 记录数；运行时的创意去重按描述归一后执行，以避免把同一玩法分配成两款游戏。创意描述含多行带引号文本，必须由 CSV 解析器读取，不能按行拆分。

分配器输入为 CSV 路径（可选锁等待时限），输出为被分配行的 JSON（CLI 只输出 `序号` 和 `创意描述`），无候选时输出 `null`。只有去除首尾空格后值等于字符串 `0` 的行有资格；`00`、`0.0`、空值不合格。原工具持有进程间锁、逐行找首个候选、将计数改为 `1` 并原子替换 CSV。平台读取该规则，但使用数据库事务预留创意，不改动原 CSV；一个批次整体预检至少 20 个候选并同时锁定，避免产生半批次或跨批次重复领取。平台显式传入随项目提供的 CSV，绕开分配器的过期默认路径。

盘点时 57 个候选意味着当前源台账理论上可满足两个完整批次并留下 17 个候选；实际启动时仍以数据库历史锁定和文件当前内容为准。人工替换必须留下原创意和替换原因记录。

## Skill 输入、输出和执行边界

### 创意分配器

- 输入：显式 CSV 路径、文件系统访问权。
- 输出：一个按 CSV 顺序选中的创意 JSON；没有候选返回 `null`。
- 依赖：Python 标准库、可写 CSV、跨进程锁。
- 平台使用：按同样精确规则进行 20 条事务式预留；原脚本作为参考源保留，不直接调用其会修改源 CSV 的 CLI。

### `h5-mobile-game-production`

- 输入：单个已分配创意、全局提示词、Skill 与 `references/platform/` 规则、独立工作目录、素材生成能力和游戏实现工具链。
- 流程门：概念/可行性、技术设计、统一风格锚点与素材表、实现、完整 QA、人工式实际游玩验证、交付。
- 输出：独立可运行离线 H5 包；至少有 `index.html`、`manifest.json`、`icon.png`、`asset_map.json`、`game_config.json`、`cover/poster.jpg`、源码、素材、设计摘要和审核材料。
- 产品规范：英文玩家可见文字；9:16 竖屏；Canvas 2D 默认；明确 Home/Play/暂停/继续/重开/结果/进阶闭环；本地资源优先；正确接平台配置、资源与存储 API；素材先生成风格锚点；实际操作和失败/成功/重开均需验证；主包（不含 cover）不超过 20 MiB，海报小于 500 KiB，可选预览视频不超过 2 MiB。
- 依赖：技能内 Python/Node 脚本、Pillow（图像处理）、Playwright/Chromium（浏览器 QA）；素材流程要求真实图像生成能力。输入包中未发现 `generate_h5_assets-2.py` 或原提示词提及的 ImageGen 插件脚本，故需走平台官方 ImageGen 适配器；无密钥时只能标为模拟素材。

### `h5-package-audit-workflow`

- 输入：明确的游戏根目录或批次根目录、必需官方文件、审核脚本、外置证据目录。
- 执行：结构与必需文件、JSON 元数据、禁止 API/协议/文件、资源引用、体积、UTF-8/乱码、`file://` 浏览器运行；需要时额外执行独立 Judge/Harness 和批次边界检查。修复按报告串行进行，每轮保留原始报告并重新构建、复查。
- 输出：包含 `PASS`、`FAIL` 或 `证据不足` 的证据化报告。缺少官方规则或任一必需证据类时不得写 PASS；静态通过、Agent 自述、模拟执行均不能替代真实运行证据。
- 依赖：Skill 中的 PowerShell、Node、Python 脚本；浏览器检查需 Playwright/Chromium。打包检查脚本入口要求证据写在交付游戏目录之外。

## 阶段间数据传递

1. 批次创建从 CSV 读取结构化行，并把创意 ID/描述和源行信息写入唯一数据库预留记录。
2. 每个任务获得独立游戏目录、批次/游戏编号、创意 JSON、全局提示词和两个 Skill 的入口及必要引用。
3. Agent 先给出素材需求；ImageGen 记录 prompt、状态、真实/模拟来源和文件路径，再将产物写入该游戏的 `assets/`。
4. Agent 将源码和配置写进同一游戏工作目录；运行构建、静态检查和离线浏览器检查，结果连同报告路径进入任务事件日志。
5. 失败报告作为修复输入进入同一任务目录，自动修复上限默认 3 次；超过上限转为人工处理。审核报告不覆盖，保留每次证据。
6. 只有真实证据满足审核规则的游戏可归档。整批必须有 20 个通过游戏；不通过时保持未完成，不用替代创意静默补齐。

## 冲突与已记录默认值

- 用户本任务规定每批 20 个、文件夹直交付且不 ZIP，优先于旧 PDF 中每包最多 10 个、ZIP 与 ZIP 大小规则；单游戏的内容规则继续遵守。
- 用户本任务规定批次目录名如 `Batch-001`，而源批次脚本要求目录名尾缀 `-<数量>`。平台使用项目级批次校验（20 个直属游戏、无 ZIP/开发残留），不把源脚本因命名而产生的误报伪装成官方 PASS。
- 全局提示词的画风索引为“本机秒数 % 3”，只可能得到 0、1、2；它后面列出的 style 3 当前不可达。保留原提示词并按原公式执行，不擅自更改。
- 全局提示词提到的素材插件及 `generate_h5_assets-2.py` 不在输入包内。默认使用服务端官方 ImageGen API；未配置凭证时使用清楚标记的模拟实现，模拟不能获准审核。
- 生产 Skill 资料建议普通 3–5 分钟关卡、8–15 关；有些更细脚本可能提高检查证据要求。按该游戏目录内完整 Skill 和审核结果执行，不以平台简化流程覆盖源规范。
- Agents API 是 Beta；用户账户权限、组织验证和可用模型在没有用户凭证时无法实际核验。未配置时可用模拟 Agent 验证工作流，界面和报告分别标记模拟/真实运行。

## 官方 API 核验记录

官方 OpenAI Agents API 托管 Codex Harness 已核验，但 CCSwitch 当前实际配置是第三方 VectorEcho Responses 端点，不能假设它暴露 OpenAI Agents sessions API；因此本项目对当前配置使用官方 Codex CLI Harness，并把 Provider URL、模型和密钥留在服务端。将来可在同一运行时适配层接入 Agents API。若直接使用 OpenAI 官方 Agents API，它是 Beta，需要 `api.agents.read`、`api.agents.write`、`api.responses.write` 权限；托管沙箱产物必须逐个下载到批次持久卷，文档当前写明 US-only 数据驻留且不符合 ZDR。

当前 CCSwitch 配置的活动 Codex 提供方为 VectorEcho API，Responses wire endpoint 的站点地址为 `https://api.vectorecho.site`，Codex 请求使用 `/v1` API 前缀，模型为 `gpt-6-astra`，其服务端凭据位于 CCSwitch 活动提供方配置；本项目通过服务端 `CCSWITCH_API_KEY` 环境变量和 Codex provider `env_key` 使用这些值。已用隔离 CODEX_HOME 对 Codex CLI 完成真实 Responses Harness smoke test。ImageGen 使用官方 Images API (`client.images.generate`) 并单独读取 `IMAGEGEN_API_KEY`，绝不把 VectorEcho 凭据误当成 OpenAI ImageGen 凭据。GPT Image 访问可能要求组织验证。ChatGPT 订阅不代表 API 调用额度。

资料核验来源（查阅日期：2026-11-07）：

- https://developers.openai.com/api/docs/guides/agents-api/overview
- https://developers.openai.com/api/docs/guides/agents-api/quickstart
- https://developers.openai.com/api/docs/guides/agents-api/architecture
- https://developers.openai.com/api/docs/guides/agents-api/environments/security
- https://developers.openai.com/api/docs/guides/agents-api/environments/files
- https://developers.openai.com/api/docs/guides/image-generation
- https://github.com/openai/codex/blob/main/sdk/typescript/README.md
