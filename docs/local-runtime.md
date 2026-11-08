# 本机官方 SDK Runner + Docker 平台

## 执行边界

Dashboard、API、工作流、PostgreSQL、Redis、构建审核工具在 Docker；宿主运行官方 SDK Runner。生产执行接口为 `server/src/sdk/types.ts` 的 `SdkAdapter`（`probe` / `execute`），由 `sdk/registry.ts` 注册三家实现。`sdk/runner.ts` 在子进程中加载官方 SDK，通过 IPC 接收会话和事件，并处理取消、总超时与 watchdog。

| Provider ID | 官方 SDK | 本机配置与运行时 |
| --- | --- | --- |
| `codex-cli` | `@openai/codex-sdk` 0.167.0 | 用 `codexPathOverride` 绑定已有原生 Codex，继承本机认证/provider |
| `claude-code` | `@anthropic-ai/claude-agent-sdk` 0.3.319 | 优先本机 Claude；否则 SDK 自带 runtime；读取 user/project/local 设置 |
| `pi-cli` | `@earendil-works/pi-coding-agent` + `@earendil-works/pi-ai` 1.5.0 | 使用与本机 Pi 同版本的官方 SDK，加载本地模型、认证、设置与资源 |

兼容 ID、`cli-bridge` 目录、`h5-cli-execution` 队列和 `cli-runner.log` 名称保留，但生产执行不再由业务代码拼 Agent CLI 参数或解析其执行协议。旧 `CliAdapter` 代码用于兼容/fixture 和本机可执行发现，不是新增 Agent SDK 的主扩展接口。

Codex 具有自身工作区沙箱；Claude/Pi 独立工作目录不是操作系统沙箱。三家宿主执行都不受 Docker 的 CPU/内存硬限制。平台提供进程隔离、目录校验、绑定与超时，不能将其描述为同等级容器强隔离。

## 启动与共享文件

`npm start` 使用 `.env.hybrid` 启动 Compose，再启动 `server/dist/cli-bridge/host.js`；`npm run runner` 可单独连接平台。宿主主动连接 `redis://127.0.0.1:16379`，不开放宿主 HTTP 服务。启动器不把 `.env.hybrid` 整体注入 SDK，旧 `.env` / `.env.local` 不覆盖本机 Agent 认证/provider。

| 用途 | 宿主 | 容器 |
| --- | --- | --- |
| 游戏源码/素材/成果 | `batches/` | `/app/batches/` |
| 原始 Skills/CSV/提示词 | `source/` | `/app/source/`（只读） |
| 日志/证据 | `logs/` | `/app/logs/` |
| 数据库 | `postgres-data` 卷 | PostgreSQL 数据目录 |
| 队列 | `redis-data` 卷 | Redis AOF |

桥接器校验相对 workspace，绑定 task/provider/session，拒绝任意主机 shell 指令和越界路径。原始 Skills 内容不改动。历史 Batch-001 和创意锁定保留，保持暂停；默认不使用已停止但保留数据的本机 PostgreSQL 5433 / WSL Redis 6379。

## 模型目录

模型和推理等级必须来自实际 SDK/本机运行时发现：

- Codex：同一已有原生程序的官方 app-server `model/list`，读取每模型 `supportedReasoningEfforts`；执行仍通过 SDK。
- Claude：官方 `Query.supportedModels()`，逐模型读取 `supportedEffortLevels`，不复制其他模型的等级。
- Pi：官方 `ModelRuntime.getAvailable()` 与 `pi-ai.getSupportedThinkingLevels(model)`，模型 ID 包含 provider。

目录失败显示 `catalogError`，不返回编造静态列表。Runner 启动时探测并将目录放入心跳；本机配置变化后重启 Runner 刷新。明确指定推理等级前必须选择具体模型，API 和宿主执行端都验证组合。模型可见不保证账号有配额或图像权限。

## 调度与手动 Session

生产阶段和手动输入都经同一宿主 `h5-cli-execution` 池，最大并发 3。宿主有单实例锁、任务锁、目录锁及 Session 绑定；`h5-cli-bridge:host` 心跳每 5 秒更新、TTL 15 秒。生产调度仍是「全批完成开发后统一审核」，审核失败最多修复 3 次，不通过则不归档。

`SessionTurn` 持久化用户输入、provider、session、模型/推理和轮次状态，`SessionEvent` 保存消息、工具、状态与错误。事件带源 ID 防止重复回放，按整数游标增量查询，每页最多 500 条；Session GUI 每 2 秒读取增量并合并同一 item 的更新，任务日志另行加载。旧日志不会被伪造成结构化消息。

手动输入仅在 Worker 已释放、任务停止、无其他输入、批次不在审核/归档时接受；冲突返回 409。使用绑定 Session 开启下一轮；无 Session 则新建。SDK 执行中的 mid-turn steering、审批 GUI、附件暂不支持。用户可取消排队/执行中的手动轮次，生产任务使用独立的取消任务操作。

接受手动输入就清除开发完成标记和审核结论，游戏变为 `NEEDS_ATTENTION`；完成后仍需重新执行构建审核。已通过或归档的成果只读。刷新页面或客户端重连可重放数据库事件，不需要让运行中的 Agent 再生成一遍历史输出。

## 资源与图像

素材阶段使用所选 Agent 实际加载的图像工具和 Skill，不设置独立 Images API Key/URL。SDK 文本执行成功不意味着图像工具可用；文件及生成来源必须保存并验证。历史 Codex 图像调用曾返回 403 分组未开通、无产图，记录保留。

单图重生成接口返回 202 后入同一队列，生成后重建并等待批次复审；不能直接修改正在审核或已归档的游戏。没有真实图像成功证据时，不宣称重生成全链路通过。

## 新增 SDK 提供方

新增 `SdkAdapter`，实现官方 SDK 的 `probe` 与 `execute`；统一返回能力、实际模型目录、Session ID、消息/工具事件、用量与成功/失败状态。注册 provider definition；补齐新建、恢复、取消、权限错误、输出去重、目录发现失败和工作目录边界测试。不得用别家参数套用，不得把SDK不支持的功能声明为已实现。

各家详细实现由 [Codex SDK说明](sdk-codex.md) 和 [Claude/Pi SDK说明](CLAUDE-PI-SDK.md) 维护。验证状态见 [SDK验证](sdk-validation.md)，旧CLI结果见 [历史混合部署验证](hybrid-validation.md)。
