# Claude Code 与 Pi 官方 SDK 适配

本平台的 `server/src/sdk/claude.ts`、`server/src/sdk/pi.ts` 直接调用官方 SDK。平台的子进程只负责承载 SDK、超时、取消、日志传输和防止重复执行，不自行实现 Agent 的工具调用循环，也不拼接 CLI 执行参数模拟 SDK。

## 依赖及本地配置

| 提供商 | 官方依赖 | 执行入口 | 本地配置 |
| --- | --- | --- | --- |
| Claude Code | `@anthropic-ai/claude-agent-sdk@0.3.319` | `query()` | 加载 `user`、`project`、`local` 设置和 Claude 原有认证 |
| Pi | `@earendil-works/pi-coding-agent@1.5.0`、`@earendil-works/pi-ai@1.5.0` | `createAgentSession()`、`session.prompt()` | 使用 `getAgentDir()`、`ModelRuntime`、`SettingsManager` 读取 Pi 原有认证、模型、Skills 和扩展 |

本机安装的 Pi CLI 已使用 `@earendil-works` 官方包名，版本为 `1.5.0`。这里没有采用旧的 `@mariozechner/pi-coding-agent` 包。Pi 是进程内 SDK，不需要另外执行 `pi` 命令，也不会启动一个自制 RPC CLI 包装层。模型认证沿用本机 Pi 配置，平台不要求重新填写 URL 或 API Key。

Claude 优先寻找本机 `claude` 可执行文件。Windows npm 启动脚本会安全解析为实际 JavaScript 入口交给 SDK；若用户设置了明确路径，路径错误将报错。没有独立 Claude 安装时，由官方 SDK 使用其随包提供的 Claude runtime，`catalogSource` 中明确显示 `SDK bundled Claude Code`，`executable` 留空让 SDK 自行定位随包 runtime，不能把说明文字当作可执行文件路径。这和 Codex 强制复用本机安装的规则不同。当前机器未发现独立 `claude` 命令。执行环境变量由宿主 SDK 子进程继承，不另建认证目录，不修改全局设置。

## 模型与推理强度

- Claude 通过官方 `Query.supportedModels()` 读取模型及每个模型的 `supportedEffortLevels`。没有公开 effort 元数据时返回空选项，保留 CLI 默认行为，不猜测支持级别。
- Pi 通过 `ModelRuntime.getAvailable()` 读取本机已配置认证的模型。模型值为 `provider/model-id`，避免两个提供商使用相同模型名时串用。推理级别通过官方 `pi-ai.getSupportedThinkingLevels(model)` 按模型计算，默认模型和默认推理强度来自 Pi 设置。
- Pi SDK 已安装但模型目录为空时，状态仍说明 SDK 可用，并提供“尚无已配置凭证的可用模型”的错误信息；这不表示生产已经可用。显式选择未配置认证的模型或该模型不支持的推理级别，会在调用前失败。
- 查询模型目录只初始化 SDK，不发送模型推理提示词。模型出现在目录里不等于账户额度、模型调用或图像生成已验证。

## 会话、事件与中断

每个游戏使用自己的工作目录和 Session ID。Claude 恢复前调用 `getSessionInfo(id, { dir: workspace })` 检查会话属于当前目录，再使用 `resume: id`。Pi 的官方 SessionManager 将 transcript 保存于该游戏的 `.factory-sessions/pi/`；恢复时只允许从此目录找到的 ID，校验实际文件路径和原始 cwd，禁止根据任意输入路径打开其他会话。

Claude 使用 `stream_event`、`assistant`、`user/tool_result`、`result`；Pi 使用 `session.subscribe()` 的消息、工具、重试和 `agent_settled` 事件。助手文字和工具记录带稳定 `itemId`，GUI 可以更新同一条消息，不为每个 token 新建气泡。推理阶段只显示执行状态。工具输出与每条展示内容限制为 80,000 字符；返回结果保留最近 300 条快照，实时事件仍交给平台持久化回调。

Claude 只有明确的 `result.subtype === 'success' && !result.is_error` 才是完成。Pi 必须收到成功的 `agent_settled` 和该回合的助手消息，且没有最终错误或取消。仅有进程正常退出、`agent_end` 或模型文字“完成”都不认定成功。游戏审核仍由独立工作流校验产物。

Claude 取消通过 SDK 的 AbortController；Pi 通过 `session.abort()`，结束后 `dispose()`。宿主保留进程级超时与退出兜底。Claude token 统计使用官方每回合主 Agent `usage`；官方 `modelUsage` 可能累计此前恢复的会话，所以没有直接将其反复计入批次。日志中的 `estimatedSessionCostUsd` 是 SDK 累计估计值，不能当作当前回合新增账单。Pi 使用 `getSessionStats()` 的本回合前后差值，避免把恢复前的 token 重复记账。

## 权限与扩展边界

工作目录隔离不等于操作系统沙箱。Claude 和 Pi 均如实返回 `workspaceSandbox: false`。Claude 使用 `acceptEdits` 并尊重已有本地规则；仍需要授权的工具请求会被拒绝并显示具体工具日志，不启用 `bypassPermissions`。如任务需要这些工具，应先在本机 Claude 配置中建立允许规则，再在 GUI 重试。

Pi 使用其本地 SDK 的工具权限。为保持与 CLI 相同的内置能力，加载官方 `createCodemodeExtension()`、`createToolSearchExtension()`、`createMcpExtension()`，保留用户默认工具和项目信任配置。平台没有声称 Pi 的 Bash/PowerShell 工具被限制在 cwd 内。游戏构建和审核依然在 Docker 环境中运行。是否可生成图片取决于选中提供商实际配置的模型、工具和扩展，不额外虚构统一 ImageGen 能力。

## 验证记录

执行 `npm run test --workspace server -- test/sdk-providers.test.ts --maxWorkers=1`：17 项通过，覆盖模型目录、按模型推理选项、默认配置继承、目录探测到实际执行的 runtime 路径传递、流式消息/工具快照、成功/错误判定、运行中取消、事件数量限制、会话恢复归属和事件持久化失败。这些是官方 SDK 接口的 mock 测试，不是付费模型调用验证。

执行 `npm run build --workspace server`：通过。

真实 SDK 只读目录探测结果保存在 `logs/sdk-provider-catalogs.json`：

- Claude SDK 初始化成功，返回 5 个模型，使用官方 SDK 随包 runtime。
- Pi SDK `1.5.0` 初始化成功，本机已配置认证的模型数为 0。
- 未发送 Claude/Pi 真实模型推理请求，未测试这些提供商的真实图像生成；没有启动生产批次。

## 官方来源

- Claude SDK TypeScript 文档：<https://platform.claude.com/docs/en/agent-sdk/typescript>
- Claude 官方 SDK 仓库：<https://github.com/anthropics/claude-agent-sdk-typescript>
- Pi 官方仓库与 SDK 文档：<https://github.com/earendil-works/pi/tree/main/packages/coding-agent/docs/sdk.md>
- Pi 安装包的 `examples/sdk/02-custom-model.ts`、`11-sessions.ts`、`14-codemode-mcp.ts` 及导出的 TypeScript 声明。

接口实现按上述锁定版本的实际声明校验。SDK 升级时应先重新运行适配器测试及目录探测，再升级锁文件。
