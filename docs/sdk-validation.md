# 官方 SDK 与 Session GUI 验证记录

记录日期：2026-11-08（北京时间）。本记录对应三家官方 SDK 适配和 Session GUI 改造；旧直接 CLI 实现的报告保留于 [历史混合部署验证](hybrid-validation.md)，不沿用为本轮真实 SDK 测试结论。

## 当前实现

- Codex：`@openai/codex-sdk` 0.167.0，绑定宿主已有原生 Codex；模型目录通过同一程序的 app-server `model/list`。
- Claude Code：`@anthropic-ai/claude-agent-sdk` 0.3.319，优先本机 CLI，无本机 CLI 时可使用 SDK runtime；模型与等级来自 `Query.supportedModels()` 的实际返回。
- Pi：`@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` 1.5.0；模型来自 `ModelRuntime.getAvailable()`，等级来自 `getSupportedThinkingLevels(model)`。
- Session GUI：持久化 `SessionTurn` / `SessionEvent`，2 秒增量回放；停止后续聊、取消手动轮次；手动改动使审核失效，归档只读。

## 本轮验证状态

| 项目 | 已知结果 | 范围 |
| --- | --- | --- |
| 当前前后端构建 | PASS | 最终执行 `npm run build`，Server TypeScript 与 Web TypeScript/Vite 均通过 |
| SDK/Server 全套测试 | PASS | 无 Redis 专用配置时 85 项通过、6 项跳过；显式指向空 Redis DB 15 后 91 项全部通过 |
| 本机启动器测试 | PASS | `npm run test:launcher`：5 项通过 |
| 真实 Redis 桥接 + fixture | PASS | Redis DB 15、模拟协议进程：6 项通过，覆盖最大并发 3、取消、重新附加、API 重启后不重复提交、回调 deadline、host 离线；不调用真实模型 |
| PostgreSQL + Redis Session 生命周期 | PASS | Redis DB 14 + 每次随机独立 PostgreSQL schema + fixture CLI：7 项通过；不操作生产 schema/队列，不调用真实模型 |
| 当前官方 Codex SDK 真调用 | PASS | `logs/sdk-codex-smoke.json`：新会话写文件及同 Session 追加均通过，`fileVerified` / `sameSession` 为 true，退出码 0 |
| Claude/Pi 官方模型目录初始化 | 已执行 | `logs/sdk-provider-catalogs.json`：Claude 返回 5 个目录项；Pi SDK 可初始化，但可用模型为空，需配置本机凭据。仅目录初始化，无推理 prompt，不作为真实调用通过证据 |
| 当前 Claude/Pi 真调用 | 待最终记录 | SDK/模型目录可用不等于真实生产请求成功；不从其他提供方的测试推断通过 |
| Session GUI 浏览器实际验收 | PASS（只读/本地 UI） | 在运行中的 Docker Dashboard 检查 20 项任务、点击进入 Agent Workspace、会话/日志入口、事件区、状态/工作目录、输入框和发送状态；模型目录列出 9 个 Codex 模型，选择模型后显示目录声明的推理档位。只在前端填入后清空测试文本，没有提交 Agent 请求 |
| 真实图像生成 | 尚无本轮成功证据 | 历史真实工具调用 403 分组未开通，且无图片；SDK 改造不自动解决 provider 权限 |
| 20 个真实游戏开发、审核、归档 | 尚未完成 | Batch-001 原 20 个任务保持暂停，不启动完整真实生产来冒充本轮测试 |

容器验收：Docker 中 API、Worker、PostgreSQL、Redis、Web 均运行；API `/api/health` 返回 200，Web `/` 返回 200。镜像包含本轮 Session 页面与测试 fixture。Batch-001 仍保持暂停，浏览器验收没有恢复它。

当前真实 Codex SDK 报告时间为 `2026-11-07T16:49:06.500Z`（北京时间 11 月 8 日 00:49）。执行路径指向宿主全局安装下的原生 `codex.exe`，版本 0.167.0；模型和推理继承本地设置。两轮使用同一 Session 并验证实际文件内容。这证明本机官方 Codex SDK 的基本执行/恢复可用，不代表所有模型、Docker 发起的完整会话链路、图像生成或 20 游戏生产已通过。

## 可复现命令与报告

```powershell
npm run build
npm test
npm run test:launcher

# 真实官方Codex SDK，会产生提供方请求
npm run test:codex

# 容器内：真实PostgreSQL/Redis + fixture Session生命周期
npm run stack -- exec -T api node server/scripts/sdk-session-smoke.mjs

# 需要运行 Redis 桥接集成时，先确认 DB 15 为空
$env:CLI_BRIDGE_TEST_REDIS_URL='redis://127.0.0.1:16379/15'
npm run test --workspace server
```

真实 Codex 脚本先创建 `smoke.txt`，随后恢复同一 Session 追加第二行；验证文件、完成事件、明确 Session ID 和输出标识。报告为 `logs/sdk-codex-smoke.json`，workspace 由报告注明，失败不转成模拟成功。

Session 集成脚本为每次运行建立随机 PostgreSQL schema，使用 Redis DB 14，并在 DB 14 非空时拒绝测试。它验证输入持久化、重复输入拒绝、生产任务与手动输入互斥、会话绑定、事件去重/游标回放、同 Session 下一轮、排队及运行取消、活动生产/归档保护。测试完成清理测试 schema 和 DB 14，保留报告 `logs/sdk-session-integration.json`。这是数据库/队列工作流测试，使用 fixture，不是真实 AI 对话。

桥接 6 项测试需要显式设置 `CLI_BRIDGE_TEST_REDIS_URL=redis://127.0.0.1:16379/15`；未设置会跳过。DB 15 必须没有既存桥接状态，不使用生产 DB 0。不得仅凭普通 `npm test` 的通过输出推断这组真实 Redis 测试已执行。

最终本轮命令结果：`npm run build` 通过；普通 `npm test` 为 85 passed / 6 skipped；设置空 DB 15 后全套为 91 passed；`npm run test:launcher` 为 5 passed；Session 生命周期集成 7 项通过。Windows 环境需先启动 Docker Compose 服务，再运行容器内 Session 脚本。

## 功能边界

手动输入只在停止任务且 Worker 已释放时接受，运行中返回 409；没有 mid-turn steering、审批交互或附件上传。手动输入完成不直接恢复生产审核状态，游戏仍为 `NEEDS_ATTENTION`，需要重新执行构建审核。已通过/归档成果只读。

Codex 使用自身工作区沙箱；Claude/Pi 只有平台独立目录与执行进程，不是操作系统沙箱。三家实际可用工具和权限由各自本机配置与账号决定。结构化事件只保存 SDK 提供的公开消息、工具结果与状态，不声称提供内部推理过程。

原 `source/` Skills 保持不变。历史失败、Session 和生产任务不删除；Batch-001 保持暂停，没有 20 个正式 PASS 成果。
