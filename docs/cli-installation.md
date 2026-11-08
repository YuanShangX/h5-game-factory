# 本机 CLI 安装

设置页通过本机 SDK Runner 检查 Codex、Claude Code、Pi 的独立 CLI 是否已安装。CLI 未安装时可以点击对应安装按钮；平台 API 只把允许列表内的提供商写入 Redis 队列，实际安装脚本和 npm 命令由宿主 Runner 执行，不会在 Docker API 容器内安装。

安装任务每个提供商同时只运行一个，最长十分钟。页面可以按安装 ID 查询状态和最近 200 条去敏后的安装日志。官方脚本失败会使用对应官方 npm 包回退；官方脚本返回成功但版本检查失败时，也会改用 npm 并重新验证。安装不会自动运行 CLI 登录，也不会写入模型服务 URL、API Key 或修改原有 CLI 配置。模型目录仍由 SDK 实际读取。

| CLI | 官方安装方式 | npm 回退 |
| --- | --- | --- |
| Codex | 官方安装页没有核实到可用的一键脚本，直接使用 npm | `npm install --global @openai/codex` |
| Claude Code | `https://claude.ai/install.sh`；Windows 使用官方 `https://claude.ai/install.cmd`。下载会重定向到 `downloads.claude.ai` 官方发行域名 | `npm install --global @anthropic-ai/claude-code@latest` |
| Pi | Unix: `https://pi.dev/install.sh`；Windows: `https://pi.dev/install.ps1` | `npm install --global --ignore-scripts @earendil-works/pi-coding-agent` |

安装命令固定在服务端 provider allowlist 中，不接受浏览器传入可执行文件、包名或 shell 命令。下载脚本仅允许预先核实的 HTTPS 官方主机，并限制为 1 MB；脚本保存在临时目录，执行后删除。进程不经过 shell 字符串解析，设置了十分钟超时，且日志会对宿主环境中常见密钥变量进行脱敏。

API:

- `POST /api/cli/install/:provider` 返回 `202 { installId, status }`。
- `GET /api/cli/install/:installId` 返回 `queued`、`running`、`completed` 或 `failed`，包含日志、错误和成功验证的版本。
- `GET /api/agent/catalogs` 和 `GET /api/settings` 的 `runtimeProviders` 从宿主 Bridge heartbeat 暴露 `cliInstalled`、`cliVersion` 和 `cliExecutable`。CLI 已安装不代表账号已经登录、模型有权限或图像生成可用。

官方来源：

- Codex CLI 安装文档：<https://developers.openai.com/codex/cli>
- Codex 官方 npm 包：<https://www.npmjs.com/package/@openai/codex>
- Claude Code 安装文档：<https://docs.anthropic.com/en/docs/claude-code/setup>
- Claude Code npm 包：<https://www.npmjs.com/package/@anthropic-ai/claude-code>
- Pi 官方仓库 README 与安装说明：<https://github.com/earendil-works/pi>
- Pi 官方 npm 包：<https://www.npmjs.com/package/@earendil-works/pi-coding-agent>
