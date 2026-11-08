# AI H5 Game Factory

平台使用官方 Agent SDK 生产 H5 游戏：Dashboard、API、工作流 Worker、PostgreSQL、Redis、构建与审核环境运行在 Docker；本机 SDK Runner 调用 Codex、Claude Code 或 Pi。每个游戏绑定独立工作目录和 Session，页面可以查看消息、工具执行、错误与用量，并在任务停止后继续同一会话。

前端为 React / TypeScript / Vite / Tailwind，后端为 Node.js / TypeScript / Express，持久化使用 PostgreSQL，调度使用 Redis / BullMQ。原始 CSV、Skills 和提示词保留在 `source/`；源资料分析见 `docs/SOURCE-ANALYSIS.md`，当前架构见 `docs/local-runtime.md`。

## 启动

本机需要 Docker Desktop、Node.js 22+，以及所选 Agent 已配置的本机账号/提供方。Codex 使用你已有的原生可执行程序；Claude Code 优先使用本机 CLI，未安装时可由官方 SDK 自带 runtime 执行；Pi 使用与本机 CLI 相同版本的官方 SDK。平台不要求重复填写 Agent API URL/Key，不改写本机登录文件。

已有工作副本已准备 `.env.hybrid`，保留原 Docker 数据库密码，不要用示例覆盖。全新部署将 `.env.example` 复制为 `.env.hybrid`，配置 Docker 数据库密码。

```powershell
npm install
npm run db:generate
npm run build
npm start
```

`npm start` 启动 Docker 平台与本机 SDK Runner。Dashboard 为 [http://127.0.0.1:4173](http://127.0.0.1:4173)，API 健康检查为 [http://127.0.0.1:4000/api/health](http://127.0.0.1:4000/api/health)。API 容器启动时执行数据库迁移，包括 SessionTurn / SessionEvent 表。

```powershell
npm run doctor
# 仅检查启动条件
npm start -- --check
# 容器已运行时，单独启动本机 SDK Runner
npm run runner
npm run stack -- ps
npm run stack -- logs -f api worker
```

按 `Ctrl+C` 停止本机 Runner；Docker 服务和持久化数据保留，Runner 心跳过期后显示离线。停止容器运行 `npm run stack -- stop`。不要执行 `down -v` 删除生产数据库和队列卷。

启动平台不会创建新批次，也不会自动恢复暂停任务。历史 Batch-001 的 20 个任务继续保留并暂停，不会把失败结果改为通过。

## 官方 SDK 与模型目录

| Agent | 官方依赖 | 执行与配置 |
| --- | --- | --- |
| Codex | `@openai/codex-sdk` 0.167.0 | SDK 调用已安装的原生 `codex.exe`，继承本机认证/provider；通过 `startThread` / `resumeThread` / `runStreamed` 执行 |
| Claude Code | `@anthropic-ai/claude-agent-sdk` 0.3.319 | 使用官方 `query`；优先本机 CLI，缺省可用 SDK 自带 runtime，读取 user/project/local 设置 |
| Pi | `@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-ai` 1.5.0 | 使用官方会话、模型运行时和资源加载器，继承本机 Pi 认证、模型及资源配置 |

安装这些 SDK 会安装其 npm 依赖。Codex 的生产执行明确绑定你已有的 native executable；Claude 的 SDK runtime 回退行为如上，不能将三家都描述为完全不带运行时依赖。

设置页的模型和推理强度来自实际发现结果，不维护静态猜测列表：Codex 使用同一已有程序的 app-server `model/list`；Claude 使用 `Query.supportedModels()` 及各模型 `supportedEffortLevels`；Pi 使用 `ModelRuntime.getAvailable()` 和 `getSupportedThinkingLevels(model)`。目录获取失败会显示错误，不虚构可选项。目录可见不等于账户一定具备调用权限或额度。

模型留空表示继承本机配置。指定推理强度前必须选具体模型，后端验证该模型当前返回的支持等级。各 Agent 配置独立保存，游戏已有 Session 继续绑定原 Agent，不因全局设置切换而串用其他提供方会话。更新本机模型/账号配置后重启 Runner，刷新设置页目录。

适配细节见 [Codex SDK](docs/sdk-codex.md) 与 [Claude/Pi SDK](docs/CLAUDE-PI-SDK.md)。

## 游戏会话页面

点击任务进入完整 Session 工作区，查看 Agent 消息、工具执行与输出、文件修改、公开状态、错误、使用量、最近输入及任务日志。结构化事件写入 PostgreSQL `SessionEvent`，手动输入写入 `SessionTurn`；页面每 2 秒按游标增量读取，刷新页面后可回放已保存事件。旧执行器任务可能只有历史日志，不会凭空补出结构化对话。

手动输入只在游戏任务停止且 Worker 已释放、无其他手动输入排队时接受。执行中请求返回 HTTP 409；先暂停等待当前步骤释放，或取消任务，再发下一轮输入。已有 Session 按明确 ID 续接，没有 Session 时建立新会话。可以取消已排队或正在运行的手动轮次。

手动输入会使此前开发/审核结果失效，游戏保持 `NEEDS_ATTENTION`；本轮结束后需点击「重新执行任务」重新构建和审核。已审核通过或已归档的成果只读。页面暂不提供执行中插入输入（mid-turn steering）、工具审批交互或附件上传；不能将停止后续聊描述为运行中实时操控。

| API | 作用 |
| --- | --- |
| `GET /api/agent/catalogs` | 返回三家 SDK 实际发现的模型和能力 |
| `GET /api/tasks/:id/session?after=<cursor>` | 读取会话事件增量、轮次和状态 |
| `POST /api/tasks/:id/session/messages` | 保存并排队下一轮文字输入，成功返回 202 |
| `POST /api/tasks/:id/session/interrupt` | 请求取消当前手动轮次 |

## 混合架构与隔离边界

```mermaid
flowchart LR
  UI[Docker Dashboard/API] --> DB[(PostgreSQL任务与Session事件)]
  W[Docker工作流Worker] --> Q[Docker Redis/BullMQ]
  UI --> Q
  Q --> H[本机SDK Runner]
  H --> C[Codex SDK]
  H --> A[Claude Agent SDK]
  H --> P[Pi SDK]
  C --> F[独立游戏目录]
  A --> F
  P --> F
  F --> W
```

本机 Runner 主动连接 `127.0.0.1:16379` 的 Docker Redis，不额外开放宿主 HTTP API。桥接路径仍命名为 `cli-bridge`、队列为 `h5-cli-execution`，生产执行已改用官方 SDK。容器共享 `batches/`、`logs/`，只读挂载 `source/`；桥接器校验目录边界并绑定任务/Session。生产与手动会话都经过同一宿主执行池，全局最多 3 个 SDK 执行；单实例锁防止重复 Runner 抢占。

Codex 使用工作区沙箱。Claude Code 与 Pi 的独立工作目录不是操作系统沙箱；二者在本机用户权限下使用本地工具与配置，平台不宣称具备与容器相同的文件强隔离。Docker 的 CPU/内存限制只作用于容器服务，宿主 SDK 使用独立进程、超时、取消和 watchdog。

## 素材生成

素材流程为「创意理解 → 素材计划 → Agent 可用图像工具 → 文件/生成记录验证 → 游戏开发」。平台不配置独立 Images API Key/URL。所选 Agent 必须具备实际图像生成工具；SDK 接入成功、模型文本返回成功都不代表图像能力可用。

素材保存到当前游戏 `assets/`，记录 Prompt、文件和生成来源。缺少图像工具、文件或证据时明确失败，不用占位图冒充真实生成。历史真实 Codex 图像调用返回 HTTP 403：`Image generation is not enabled for this group`，没有产图；需为当前提供方分组开通能力或切换本机可用配置，该历史失败不会因 SDK 改造自动成为成功。

`POST /api/assets/:id/regenerate` 返回 202 后，在同一受限队列重生成指定素材，重新构建并等待批次复审。正在执行/审核或已通过/归档的游戏不能直接修改；请求接受不等于生成完成。

## 从启动到首批生产

1. 执行 `npm start`、`npm run doctor`，确认 Docker 服务及本机 SDK Runner 心跳正常。
2. 设置页选择 Agent、实际模型目录中的模型及支持的推理等级；确认本机认证和图像能力可用。
3. 点击「启动生产」，按原 CSV/Skill 规则锁定 20 个不同创意；剩余不足 20 个时拒绝创建。
4. 最多 3 个 Worker 推进素材计划、生成、游戏开发和容器构建。点击各任务查看 Session GUI、日志和异常。
5. 整批 20 个游戏全部开发完成后才统一打包审核。失败游戏按具体报告修复、重建、复审，默认最多 3 次；超限进入人工处理，批次保持未完成。
6. 全部真实审核通过后交付 `batches/Batch-###/` 下 20 个完整游戏文件夹、审核报告、`batch-summary.md` 与 `games-index.csv`，不生成 ZIP。

确定性监督器负责开发完成屏障、批次审核、重试、租约恢复和归档；它不是额外 LLM 管理者，不会自行修改审核标准。暂停停止领取新生产任务，运行任务在安全阶段边界暂停。

## 配置与数据

混合部署只读取 `.env.hybrid`（可用 `HYBRID_ENV_FILE` 覆盖），不把旧 `.env` / `.env.local` 的 Agent 凭据灌入 SDK 环境。认证和 provider 从原始宿主环境及各 SDK 的本机配置继承。

| 变量 | 用途 |
| --- | --- |
| `PORT` / `WEB_PORT` | API 4000 / Dashboard 4173 |
| `CLI_BRIDGE_REDIS_PORT` | Redis 回环端口，默认 16379；名称为兼容保留 |
| `POSTGRES_PASSWORD` / `POSTGRES_PASSWORD_URL` | Docker 数据库密码及 URL 编码形式；已有卷必须保持原值 |
| `AGENT_RUNTIME` | `codex-cli`、`claude-code`、`pi-cli`；ID 为兼容保留，真实执行使用 SDK |
| `AGENT_MODEL` | 空值继承本机默认模型，非空需存在于实际目录 |
| `AGENT_REASONING_EFFORT` | 空值继承；指定时需匹配具体模型支持等级 |
| `WORKFLOW_BATCH_SIZE` / `WORKFLOW_MAX_CONCURRENCY` | 20 / 3，SDK 执行硬上限 3 |
| `WORKFLOW_MAX_REPAIRS` / `WORKFLOW_TASK_TIMEOUT_MS` | 3 / 单次执行超时，示例 7200000 毫秒 |
| `API_CALLS_PER_MINUTE` | 阶段调用频率限制，不等于 SDK 内部每轮请求数限制 |
| `MONTHLY_BUDGET_USD` | 预算配置，不代表可靠的提供方费用强制拦截 |

生产目录为 `batches/.staging/<Batch>/Game-###/`，正式归档只有全部通过后才生成。PostgreSQL 保存任务、创意锁定、会话轮次/事件与错误，Redis AOF 持久化队列。Runner 日志保留在 `logs/hybrid/cli-runner.log`（历史文件名）。旧 Docker 数据和本机原生实验数据均保留；当前默认部署不使用已停止的本机 PostgreSQL 5433 / WSL Redis 6379。

## 测试与限制

```powershell
npm test
npm run test:launcher
# 真实官方Codex SDK：新会话写文件，并恢复同一会话追加
npm run test:codex
# 独立PostgreSQL schema + Redis DB14 + fixture的Session集成
npm run stack -- exec -T api node server/scripts/sdk-session-smoke.mjs
```

`test:codex` 可能消耗当前提供方额度，报告写入 `logs/sdk-codex-smoke.json`。Session 集成脚本使用独立数据库 schema 和预检为空的 Redis DB 14，测试结束清理测试数据；使用 fixture，不调用真实模型，不应称为真实 AI 生产测试。Redis 桥接测试另外使用 DB 15。

当前真实官方 Codex SDK 的新会话写文件、同 Session 恢复追加已通过，报告为 `logs/sdk-codex-smoke.json`；Claude/Pi 已执行官方模型目录初始化，但目录返回不代表真实推理调用通过。其他测试与最终验收记录见 [SDK 验证记录](docs/sdk-validation.md)。旧 CLI 版本结果保留在 [历史混合部署验证](docs/hybrid-validation.md)，不能自动算作本次三家 SDK 或 Session GUI 全部通过。历史图像权限错误仍需解决；完整 20 个真实游戏全部审核通过的端到端生产验收尚未完成，Batch-001 保持暂停。

## 排障

- Runner 离线：运行 `npm run runner`，检查 Docker Redis 16379 和 `logs/hybrid/cli-runner.log`。
- 模型目录为空：查看各 SDK 的目录错误和本机登录配置，重启 Runner 后刷新页面；不要填入猜测的模型/推理等级。
- CLI/SDK 登录、余额或权限错误：在本机同一账号环境检查提供方，不需要在平台再填 URL/Key。
- Claude 工具权限失败：本地规则未授权的请求会被拒绝并记录；页面没有审批弹窗，配置本机规则后重试。
- 手动输入返回 409：任务尚未释放 Worker、已有输入、正在审核或已经归档；等待停止或按界面取消后再试。
- 会话执行完仍需人工处理：手动修改已使审核失效，点击重新执行任务完成构建/审核。
- 素材失败：确认所选 Agent 实际具备图像工具与权限，不把文本或占位图片当成成功。
- 数据库失败：核对 Docker 旧卷密码；重建容器不会重置已有数据库密码。
