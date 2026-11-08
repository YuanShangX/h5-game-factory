# Codex 官方 SDK 适配

平台执行游戏 Agent 使用 `@openai/codex-sdk` 0.167.0 的 `Codex.startThread()`、`resumeThread()` 和 `Thread.runStreamed()`。平台的 SDK 适配器只负责绑定工作目录、会话、模型参数、事件及取消信号；不再自行拼接 `codex exec` 参数或自行解析执行 JSONL。

官方 SDK 底层本身会启动 Codex CLI。适配器先查找宿主机已有的 Codex，解析官方 npm 启动器对应的原生可执行文件，再通过 `codexPathOverride` 指定它。因此安装官方 SDK 可能带来其 npm 依赖，但生产执行不会选择 SDK 附带的 CLI，也不会使用 `npx` 自动下载或重新安装用户的 CLI。

## 配置与隔离

- 宿主机保留原来的登录、provider 和用户配置；平台不创建第二套 API URL、API Key 或 `CODEX_HOME`。
- `CODEX_CLI_PATH` 可选；为空时查找宿主机 PATH，忽略项目 `node_modules/.bin`。
- 模型与推理强度为空时继承本地配置；设置值通过官方 SDK 的 `model`、`modelReasoningEffort` 传递。
- 每个游戏设置独立 `workingDirectory`，使用官方 `workspace-write` 沙箱和 `approvalPolicy: never`。宿主机的沙箱支持情况仍取决于本地 Codex 与操作系统；工作目录隔离不是 Docker 级容器隔离。
- 继续游戏时只使用数据库保存的具体 session UUID，不使用 `--last`，也不在恢复失败时偷偷开始新会话。
- SDK 的 `AbortSignal` 负责取消；平台宿主 runner 负责进程退出、总超时与 watchdog。

## 模型与推理强度目录

官方 TypeScript SDK 目前没有模型发现方法。适配器对同一份本地 Codex 执行只读的官方 app-server 协议：`initialize` → `initialized` → `model/list`。支持 `nextCursor` 分页，读取 `model`、`displayName`、`supportedReasoningEfforts`、`defaultReasoningEffort` 和 `isDefault`，随后结束发现进程。执行 Agent 仍然通过 SDK。

界面显示这份 CLI 返回的目录，不维护手写模型列表。发现失败时返回空列表及 `catalogError`，不伪造可用模型。模型目录可见不代表账户一定有实际调用额度；真实执行错误会显示在任务会话中。

## 会话 GUI 事件

SDK 的 assistant message、shell 命令及输出、文件改动、MCP 工具调用、搜索、待办和 token 使用量分别映射为平台事件。工具更新保留同一个 item ID，runner 为每次调用添加 turn ID，以区分不同轮次。不会持久化内部 reasoning 内容。日志中的环境变量凭证会脱敏，保留的输出和事件有长度上限。

SDK 不提供对运行中 `runStreamed()` 注入新输入的接口。界面输入只能在上一轮停止后通过 `resumeThread()` 开启下一轮；不要把这个能力描述成实时 steering。用户可以先停止运行，再继续同一个 session。

## 验证

```powershell
npm run build --workspace server
npx vitest run server/test/sdk-codex.test.ts
npm run test:codex
```

单元测试模拟 SDK 事件与模型目录协议，覆盖创建/恢复会话、调用参数、工具快照、取消、错误和不完整响应、凭证脱敏、分页、发现超时。它们不代表真实 AI 测试。

`test:codex` 使用真实官方 SDK，串行新建会话写入 `smoke.txt`，随后恢复同一个会话追加内容。每轮限时 120 秒，使用宿主机既有认证，可能产生模型费用；不会创建生产 Batch。结果记录在 `logs/sdk-codex-smoke.json`，文件证据保存在报告内的 workspace 目录。失败不会改写成模拟成功。

官方依据（已读取，并用本机 CLI 生成协议类型核对）：

- https://developers.openai.com/codex/sdk
- https://developers.openai.com/codex/app-server

本机目录发现实测：2026-11-08，Codex CLI 0.167.0，`model/list` 成功返回 9 个模型。该数字只描述本次验证，平台不依赖此数量。

本次真实 SDK 冒烟也已通过：2026-11-08，创建会话与恢复会话的 UUID 相同，两次文件内容均通过读取验证，退出码均为 0。详细执行证据见 `logs/sdk-codex-smoke.json`。专用单元测试 11 项通过；这两类验证分别记录，不把模拟结果算成真实模型执行。
