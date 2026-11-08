# 混合部署验证记录

> 历史验证记录：以下结果对应三家官方 SDK / Session GUI 改造之前的直接 CLI 实现，保留原始报告和失败证据用于追溯。它们不自动构成本轮 SDK 的通过结果。当前架构见 [运行说明](local-runtime.md)，当前验证见 [SDK 验证记录](sdk-validation.md)。文中“最终运行状态”描述的是该历史验收时刻。

记录日期：2026-11-08（北京时间）。当前架构为 Docker 中的 Dashboard、API、工作流 Worker、PostgreSQL、Redis、构建与审核工具，加宿主机已有 Codex CLI / 本机 runner。CLI 复用本机登录和 provider 配置，平台不新增 Agent 或 ImageGen API Key/URL。

## 已执行结果

| 验证项 | 结果 | 证据及边界 |
| --- | --- | --- |
| 真实本机 Codex 新会话 | PASS | `logs/native-cli-smoke.json`；本机 Codex 0.167.0，模型和推理强度继承本地配置 |
| 真实本机 Codex 按 ID 恢复 | PASS | 同一报告中 `new` / `resume` 均 `passed: true`、退出码 0，返回同一个 Session ID |
| 真实 CLI 图像工具调用 | FAIL（权限） | `logs/cli-image-smoke/reports/image-proof.json`；确实调用 `image_gen.imagegen`，返回 HTTP 403 |
| 实际图片产出 | 无 | 上述报告 `output_created: false`、`original_generated_path: null`；不得标为生成通过 |
| Docker Redis / BullMQ + fixture CLI 桥接 | 5 项 PASS | `server/test/cli-bridge.integration.test.ts`；使用独立 Redis DB 15，CLI 为本机测试协议进程 |
| 启动器配置与环境隔离测试 | 5 项 PASS | `npm run test:launcher`，包括混合配置不读取旧提供方凭据、runner 环境继承及端口检查 |
| Compose 配置校验 | PASS | `docker compose --env-file .env.hybrid config -q` |
| 前后端构建、Docker 镜像与服务启动 | PASS | 已完成实际 build/up；API、Worker、Web、PostgreSQL、Redis 均运行，doctor 通过 |
| 平台设置、跨进程实时通知、任务保留 | PASS | `logs/hybrid-platform-smoke.json`；容器内实测设置保存/无部分提交、Redis 到 SSE 通知、3 Worker、原20任务状态未变 |
| 真实 Codex 经 Docker Redis 桥接写文件 | PASS | `logs/hybrid-cli-smoke.json`；宿主客户端 → Docker Redis → 本机 CLI，生成 bridge-ok.txt |
| 容器客户端发起真实 CLI 续接 | FAIL（外部运行错误） | 两次确实进入本机 CLI：第一次提供方503，第二次CLI内存分配失败；未生成目标文件，不宣称端到端续接通过 |
| 单元/本机进程测试 | 57 项 PASS | `npm test`，含损坏PNG/目录逃逸、CLI命令和会话、配置继承、孤儿进程watchdog；另外5项真实Redis集成已单独运行通过 |
| 20 个真实游戏全部开发、审核、归档 | 未通过验收 | 尚未完成此项生产；历史 20 个任务保持暂停，没有批量 PASS 成果 |

真实 Codex 文本报告时间为 `2026-11-07T15:38:54.813Z`。该报告证明宿主已有 CLI 的实际请求与会话恢复可用，不代表模型具备图片权限，也不代表通过 Docker 桥接完成真实游戏生产。

## 桥接集成测试具体覆盖

1. 同时提交 6 个 fixture 任务，通过真实 Redis/BullMQ 派发给宿主执行器；核对 6 个独立 Session、工作目录、素材/源码可用的目录映射与结果记录。根据进程起止时间计算，最大实际并发为 **3**。
2. 通过 Redis 取消一个运行中的 fixture Session，返回取消失败结果；另一个游戏仍可正常完成。
3. 新客户端使用已持久化 Session ID 重新附加到已有执行，两个客户端收到同一结果，结果文件仅写一份。该项验证客户端重新附加，不等于模拟整台电脑断电。
4. Session 持久化回调一直不返回时按 deadline 抛错，避免工作流无限等待。
5. host 正常关闭后，桥接状态报告离线。该项不单独证明所有突然崩溃或网络分区场景均已覆盖。

测试显式要求非生产 Redis DB，并在发现该数据库已有桥接状态时拒绝执行。测试清理只针对自己的桥接队列/命名空间；不将生产 DB 0 清空。测试 CLI 由脚本输出协议事件和文件，不调用真实 AI API。

桥接集成测试需要显式设置 `CLI_BRIDGE_TEST_REDIS_URL=redis://127.0.0.1:16379/15`。未设置时该组测试会跳过，因此普通 `npm test` 的通过结果不能单独作为这 5 项真实 Redis 集成测试的执行证明。

## 当前图像能力阻塞

真实调用返回原文：

```text
HTTP 403 Forbidden
Image generation is not enabled for this group
```

这说明当前 CLI 提供方/分组没有开通该图像工具能力。解决方式是在当前提供方开通对应权限，或使用已经具备该能力的本机 CLI 配置；不需要在平台再填写一套独立 Images API Key。未实际成功生成前，不得把文本回复、模拟图片、占位素材或生成记录声明视为真实图像证据。

## 单张素材重新生成

接口仍为 `POST /api/assets/:id/regenerate`，但返回的是 **202 Accepted**：只代表任务已进入同一受并发限制的 Worker 队列。随后由本机 CLI 重新生成该素材，验证对应游戏目录中的文件和生成记录，重新构建并返回批次审核屏障。不得绕过复审直接归档。

仅允许未归档批次中的停止任务申请（待批次审核、失败、需要人工处理或已取消）；正在运行、审核中的批次以及已通过/归档游戏不允许并发改写。此功能已接入代码；在当前图像权限 403 尚未解决时，未声称单张真实素材重生成全链路通过。

## 数据与未完成项

原 Docker 数据卷、Batch 和 20 个任务保留，流程保持暂停，不会因启动平台自动新建生产批次或将历史失败改为成功。本机原生实验 PostgreSQL 5433 与 WSL Redis 6379 已停止，数据目录仍保留；默认混合部署不使用它们。

仍需解决当前 provider 的真实图像权限、503和本机内存不足，再完成容器发起的真实CLI续接、单张素材真实重生成与复审，以及 20 个真实 AI 游戏全部通过审核并归档的端到端生产验收。这些项目与现有单元/fixture 测试、真实文本 CLI 连通测试分别记录。

实际资源检查：2026-11-08 00:14 左右本机16 GB物理内存仅剩约257 MB可用，CLI日志出现 `memory allocation of 899118 bytes failed`。未为掩盖错误自动切换模型/提供方或修改用户CLI配置。

最终运行状态：平台Docker5服务运行，本机runner在线；并发设置3，修复上限3。Batch-001暂停，8等待、9需人工处理、3取消、0审核通过。
