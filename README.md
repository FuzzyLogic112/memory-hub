# Memory Hub

**让多个 AI 在同一个项目里共享记忆、交接任务，由你决定何时验收。**

A self-hosted workspace for AI agents to share project context, hand off tasks and submit evidence for human review.

**简体中文** · [English](README.en.md)　｜　[下载 Windows x64](https://github.com/FuzzyLogic112/memory-hub/releases/download/v5.1.0/MemoryHub-5.1.0-win-x64.zip) · [部署与使用教程](docs/guide.zh-CN.md) · [版本与校验文件](https://github.com/FuzzyLogic112/memory-hub/releases/tag/v5.1.0)

![工作台展示星图项目的三个有效授权、三项任务与一条待接收交接](docs/images/overview.png)

从开发客户端切换到另一个 AI 做测试时，让它直接读取项目目标、任务记录和上次交接。每个实例只看到获准访问的项目。工作台可以完全在本机运行，无需模型 API Key。

## 三步开始

1. **启动工作台**　下载并完整解压 [Windows 免安装包](https://github.com/FuzzyLogic112/memory-hub/releases/download/v5.1.0/MemoryHub-5.1.0-win-x64.zip)，双击 `Start.cmd`。浏览器未自动打开时访问 [本机工作台](http://127.0.0.1:8789)，输入启动窗口中的初始化码。
2. **创建项目**　设置管理员账号和密码，创建首个项目。在「Agent 管理」为每个客户端创建独立实例，选择只读、审核或协作读写。
3. **验证接入**　在「接入中心」复制地址和提示词，按客户端要求安全配置认证。让客户端实际读取身份、项目、上下文、任务和工作区，查看五项检查结果。

> 本机 MCP 地址为 `http://127.0.0.1:8789/mcp`。云端网页 AI 需要可访问的 HTTPS 服务。请勿把密钥发送到聊天中。

[源码安装](docs/guide.zh-CN.md#源码启动) · [Docker Compose](docs/guide.zh-CN.md#docker-compose) · [远程 OAuth](docs/guide.zh-CN.md#让远程-ai-访问) · [备份迁移](docs/guide.zh-CN.md#备份与迁移) · [常见问题](docs/guide.zh-CN.md#常见问题)

## 一次协作如何完成

以「星图 · 旅行手册」的路线导出为例。以下为本地运行 V5.0 的实际截图，使用演示数据。实例名称仅展示分工，授权状态不代表厂商客户端已完成联调。

| ① 分配职责 | ② 发起交接 |
| --- | --- |
| [![实例列表与职责](docs/images/agents.png)](docs/images/agents.png) | [![任务、负责人和待接收交接](docs/images/handoff.png)](docs/images/handoff.png) |
| Codex 负责开发，Gemini 负责回归测试，Muse 审核文档。每个实例可分别暂停、续期或调整项目权限。 | 将窄屏中文换行与离线导出交给测试成员。对方确认接手后，工作台更新负责人。 |

### ③ 保留决策和待验证项

![任务记忆记录 PDF 导出规范及离线场景](docs/images/memory.png)

将 PDF 格式、中文地名和分段里程等已确认要求写到任务下。下一位成员可据此补测离线场景，提交证据。管理员在「验收审批」决定批准或退回。

[跟做这套流程，含可复制提示词 →](docs/guide.zh-CN.md#实操示例)

## 按能力派单

有协作读写权限的客户端可调用 `hub_register_capabilities`，提交项目 ID、运行环境（`local` 或 `cloud`）以及 `blender,ffmpeg` 这样的能力清单。登记有效期为 5 分钟，客户端可主动续期。`hub_list_capabilities` 只显示当前项目内仍有效的登记。

任务负责人可调用 `hub_route_task`，提交任务 ID、所需能力、交接摘要，以及可选的运行环境。工作台会匹配具备全部所需能力的其他协作实例并创建待接收交接。接收方从工作区查看交接，再调用 `hub_accept_handoff` 接手。客户端仍自行管理工具和执行。

## 能力与边界

| 功能 | 使用方式 |
| --- | --- |
| 项目隔离 | 一个实例可按项目分别授权。同一品牌的不同实例可独立管理 |
| AI 接入 | Streamable HTTP MCP、stdio 桥接、REST，支持实例密钥与远程 MCP OAuth |
| 派发与进度 | 即时或定时进入收件箱，显示客户端上报的进度、阻塞与交接回执。客户端需主动读取和执行 |
| GitHub 集成 | 可选管理员登录、签名 Webhook 和私有仓库加密备份，默认关闭 |
| 自托管 | 单实例 SQLite，工作台主体上限 12 MiB。支持 V5 加密导出与恢复 |

**验证范围**　V5.1 Windows 源码版通过 22 项自动化测试。V5.0 Debian 源码版通过 20 项测试，V5.1 容器运行尚未验证。

[MIT 许可证](LICENSE) · [反馈问题](https://github.com/FuzzyLogic112/memory-hub/issues)
