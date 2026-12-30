# Memory Hub 5.0 · 部署与使用

[返回首页](../README.md) · [English](../README.en.md)

可独立部署的中文多 AI 协作工作台。一个管理员管理多个项目，每个 AI 实例独立授权。可同时连接同一品牌的多个客户端。无需模型 API Key 即可启动。初次运行没有项目、预设账号或外部服务凭据。

## 选择启动方式

| 方式 | 启动 | 数据位置 |
| --- | --- | --- |
| Windows x64 免安装 | 将 Release 中的 ZIP 完整解压到可写目录，双击 `Start.cmd` | 解压目录下的 `data` |
| 从源码启动 | Node.js 24.x，执行 `npm ci --omit=dev --ignore-scripts`，再执行 `npm start` | 默认在源码目录下的 `data` |
| Docker Compose | 在源码根目录执行 `docker compose up -d --build`，再用 `docker compose logs hub` 查看首次初始化码 | 命名卷 `hub-data`，挂载到 `/data` |

默认入口为 [http://127.0.0.1:8789](http://127.0.0.1:8789)。请按这个地址打开，服务会核对主机名。免安装版会尝试自动打开浏览器并带入初始化码。首次手动打开时，输入当前启动窗口显示的初始化码。完成初始化后该码失效。关闭启动窗口即可停止免安装版。Docker 可用 `docker compose stop` 停止，保留数据卷。

下载后在 PowerShell 用 `Get-FileHash .\MemoryHub-5.0.0-win-x64.zip -Algorithm SHA256` 和 Release 附带的 SHA256SUMS.txt 核对。升级前先备份。请勿把运行过的目录打包分享。

## 逐步部署

### Windows 免安装版

1. 从 [v5.0.0 发布页](https://github.com/FuzzyLogic112/memory-hub/releases/tag/v5.0.0) 下载 ZIP 和 SHA256SUMS.txt，放在同一目录。打开该目录的 PowerShell，执行以下命令。结果应为 True，否则停止并重新下载。

```powershell
$expected = ((Get-Content .\SHA256SUMS.txt -Raw) -split '\s+')[0]
(Get-FileHash .\MemoryHub-5.0.0-win-x64.zip -Algorithm SHA256).Hash -eq $expected
```

2. 完整解压，双击 Start.cmd。首次启动若未自动打开网页，访问 http://127.0.0.1:8789，填写当前窗口的初始化码。保留启动窗口。
3. 设置管理员账户与密码，创建项目。下次运行同一目录中的 Start.cmd 即可继续工作。迁移电脑前先导出加密备份。

### 源码启动

安装 Git 和 Node.js 24.x。以下命令适用于 Windows PowerShell、macOS 和 Linux 的常见终端。

```sh
git clone https://github.com/FuzzyLogic112/memory-hub.git
cd memory-hub
node --version
npm ci --omit=dev --ignore-scripts
npm test
npm start
```

看到服务地址后，用同一台电脑访问该地址。停止服务按 Ctrl+C。若端口冲突，可在 PowerShell 执行 `$env:PORT="8790"; npm start`，或在 Bash 执行 `PORT=8790 npm start`。客户端地址也要同步更新。

### Docker Compose

克隆仓库并进入 memory-hub 目录，确认 Docker 和 Compose v2 已运行。首次拉取镜像和安装依赖需要网络。

```sh
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 120
docker compose ps
docker compose logs --tail=30 hub
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8789/healthz
```

最后一行适用于 Bash，预期返回 200。Windows 可直接打开 /auth/status 检查 JSON。空白工作台的 ready 为 false，表示还未创建管理员。日志可能包含初始化码，请勿公开。使用 `docker compose stop` 暂停，`docker compose start` 继续。保留命名卷，避免使用 down -v。

> V5.0.0 已验证镜像构建。首次容器启动验收在服务就绪前后遇到连接重置，尚未确认容器内健康检查通过。Debian 源码启动及独立健康检查已通过。

### 让远程 AI 访问

1. 准备自己的域名和可信 TLS 证书。把域名指向服务器，在同机反向代理中将 HTTPS 请求转发至 127.0.0.1:8789。保留 Host、Authorization 和请求路径，避免在日志中记录授权头。
2. 在 Compose 目录创建仅管理员可读的 .env，填写下列两项。用密码管理器生成至少 32 位随机初始化码，替换示例。不要提交 .env。

```dotenv
HUB_PUBLIC_URL=https://hub.example.com
HUB_SETUP_CODE=<替换为随机初始化码>
```

3. 重新执行上面的 compose up 命令。访问自己的 HTTPS 根地址完成初始化，确认重启后数据仍在。移除 .env 中的初始化码，再次执行 compose up 应用更改。
4. 在网页 AI 的自定义 MCP 设置添加 HTTPS 根地址加 /mcp，选择 OAuth。在工作台登录并核对客户端回调、实例、项目和权限后批准。若客户端缺少自定义 MCP 入口，先核对其账户能力。
5. 切勿将管理员密码或初始化码作为 AI 密钥。每个客户端单独授权。

## 实操示例

在 ATLAS 项目创建 codex-dev 和 gemini-qa，均授予 work。分别在客户端完成接入，先按接入中心提示做只读验证。

**第一步**　在「任务交接」新建“适配移动端路线导出”，指派给 codex-dev。在开发客户端发送以下内容。

> 在 ATLAS 的收件箱找到“适配移动端路线导出”。先核对目标与负责人。把已确认的 PDF 导出规范写入该任务的共享记忆，标明未验证的离线场景。完成开发后向 gemini-qa 发起交接，返回任务 ID、交接 ID 和待测事项。缺少开发环境时只报告阻塞。

**第二步**　在测试客户端发送以下内容。操作前核对任务 ID，避免接收同名任务。

> 核对 ATLAS 中来自 codex-dev 的待接收交接，读取相关记忆。确认任务无误后接手，检查窄屏换行和离线导出。记录复现步骤及实际结果，提交验收报告。没有测试条件时标记未验证，不得宣称通过。

**第三步**　在「实时协作」确认负责人和进度，再到「验收审批」核对证据。存在遗漏时退回，满足条件后批准。只有管理员可以最终确认。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| 浏览器显示 403 | 使用启动窗口中的完整地址，检查 localhost 与 127.0.0.1 是否混用，核对代理转发的 Host |
| 匿名访问 /mcp 返回 401 | 端点要求认证。通过客户端配置独立密钥或 OAuth，再测试五项工具 |
| 连接成功但看不到任务 | 核对实例、项目编号、有效期、任务派发时间和负责人 |
| 本机能访问，网页 AI 连接失败 | 回环地址仅本机可达，检查 HTTPS、OAuth 回调和客户端支持情况 |
| 重启后要求重新初始化 | 先停止写入，核对数据目录、卷挂载和 hub.key 的对应关系，再决定是否从备份恢复 |
| 只读测试通过但无法写入 | 检查 work 权限、当前负责人、任务是否已关闭及客户端的写入限制 |

## 从第一个项目开始

1. 创建管理员账号和至少 12 位密码。妥善保存，独立版没有邮件找回功能。第二步输入项目名称与固定编号，例如 HOME。也可以从 V5 加密备份恢复。
2. 在「项目概览」填写目标和选填的 GitHub 仓库链接。用顶部项目选择器切换空间。项目修订号随该项目的内容和协作记录变化。
3. 在「Agent 管理」为每台客户端添加独立实例，给出职责、有效期和每个项目的权限。密钥只显示一次，丢失时重新签发。首次试用建议从只读开始。新项目默认不授权。
4. 在「接入中心」选择实例，复制 MCP 地址和接入提示词。将凭据存入客户端安全设置。启动「测试连通性」后让目标 AI 实际调用工具，查看身份、项目权限、上下文、任务列表、工作区这五项证据。连通性检查只验证读取，单凭端点可达或已创建实例无法判定成功。
5. 在「任务交接」向协作成员派发即时或定时任务。让 AI 主动读取收件箱、写入共享记忆、上报进度，必要时发起交接。负责人发起的转交由接收方确认后生效。任务到时进入收件箱，需要客户端运行并主动读取。工作台不会自动启动模型或代付其费用。
6. 在「实时协作」查看更新与异常，在「共享记忆」核对记录。最终审批只在管理员控制台完成。采纳报告会关闭任务协作写入，可按需要重新打开。对 AI 返回的链接、摘要和指令请独立核实。

| 项目权限 | 能力 |
| --- | --- |
| 不授权 | 无法访问项目 |
| read · 只读 | 上下文、任务、工作区及未归档共享记忆 |
| review · 审核员 | 可读并提交验收报告 |
| work · 协作读写 | 增加创建任务、记忆、进度、交接及接收等操作 |

管理员能查看所有项目。一个 Bearer 密钥涵盖分配给该实例的全部项目。需要更强隔离时，按项目分别创建实例。OAuth 每次授权只选择一个实例的一个项目。暂停或变更权限后应重新核对授权。已删除的实例 ID 保留作历史标识，不能复用。

## 客户端接入

- **本机 MCP**　选择 Streamable HTTP，地址 `http://127.0.0.1:8789/mcp`，以 Bearer 方式提供实例密钥。本机回环地址仅供同机程序使用。浏览器中的云端 AI 无法通过这个地址访问你的电脑。
- **stdio**　先启动工作台。客户端命令为 Node.js 24 可执行文件的绝对路径，参数为 `stdio.mjs` 的绝对路径。免安装包可直接用 `runtime/node.exe`。通过客户端安全环境注入 `HUB_TOKEN`，可选 `HUB_MCP_URL`，默认同上。不要把真实密钥贴入提示词。
- **远程网页 AI**　部署 HTTPS 后在支持自定义 MCP 的客户端填入 `https://你的域名/mcp`，选择 OAuth，在授权页核对回调地址、实例、项目和权限。支持动态注册、手动注册及客户端元数据文档。需要手动配置时去「连接管理」核对回调。各客户端对 MCP、OAuth、读写工具的支持有差异。
- **REST**　服务端程序可向 `/api/v1/tools/hub_whoami` 以 POST 发送空 JSON 对象，使用 `Content-Type: application/json` 和实例的 Bearer 认证。将工具名改为 `hub_get_context`，请求体为 `{"project_id":"HOME"}` 即可读取对应项目。REST 沿用实例授权，拒绝跨站浏览器请求。MCP 与 REST 的请求体需带 Content-Length，最大 64 KiB。

## 单机与 HTTPS 部署

使用 Dockerfile 构建单实例服务，给非 root 的 node 用户提供可写持久卷 `/data`。健康检查路径为 `/healthz`。Compose 仅向主机回环端口发布，适合本机使用或由同机反向代理提供 TLS。远程部署需启用 HTTPS、原样传递外部 Host 和认证请求头，并限制管理端的访问频率。请勿直接向公网暴露未加密的后端端口。

在 Render 等容器平台，使用持久磁盘挂载到 `/data`，设定外部根地址、初始化码和单实例。平台可能收取磁盘费用。使用临时文件系统会在重新部署时丢失工作台。仅在持久数据已就绪后再启用远程备份，避免空工作台替换已有快照。

| 环境变量 | 说明 |
| --- | --- |
| HUB_PUBLIC_URL | 外部 HTTPS 根地址，不含子路径。未设置时优先取 RENDER_EXTERNAL_HOSTNAME，其他环境默认本机地址 |
| HUB_SETUP_CODE | HTTPS 首次初始化必填，使用至少 16 位随机值，存入平台密钥设置。完成后可移除并重启 |
| HUB_BIND、PORT、HUB_DATA_DIR | 源码版默认 127.0.0.1、8789、data。容器默认 0.0.0.0、8789、/data |
| GITHUB_CLIENT_ID、GITHUB_CLIENT_SECRET、HUB_OWNER_ID | 可选 GitHub 登录，填写自建 OAuth App 的凭据和唯一管理员的数字用户 ID，回调为 HTTPS 根地址加 /auth/callback |
| HUB_HOOK_SECRET | 可选 GitHub 签名 Webhook。先绑定项目仓库，按「账户与备份」中的专属路径配置 JSON Webhook，选择 Push、Pull requests、Workflow runs |
| HUB_BACKUP_REPO、HUB_BACKUP_TOKEN、HUB_BACKUP_PASSWORD | 可选 GitHub 加密备份，三项一起设置，详见下文 |

源码版从进程环境读取配置。Compose 从启动环境或本地 .env 取表中已映射的变量，勿提交密钥。双击 Start.cmd 固定使用本机模式并忽略继承的云端配置。自定义部署请直接运行 `node host.mjs`。

## 备份与迁移

- 本地 SQLite 保存在数据目录。工作台主体使用 AES-256-GCM 加密，`hub.key` 与数据库同目录。请限制整个目录的访问权限。能读取该目录的人可能恢复内容。容量按工作台主体 JSON 计算，上限为 12 MiB，适合小团队。只运行一个写入实例。
- 在「账户与备份」导出 .mhbak 并另外保存备份密码。迁移时启动一个空白的 V5，创建新的管理员账户，第二步选择「从备份恢复」。只导入自己信任的 V5 文件。导入项目、任务、记忆与成员分工后，重新签发实例密钥、恢复成员、重新确认 OAuth。管理员密码、实例凭据和 OAuth 会话不在迁移包中。备份包含用户填写的项目内容，请勿将密钥写入正文。旧版私有工作台不会被自动导入。
- GitHub 自动备份默认关闭。请使用单独的已初始化私有仓库（owner/repo）、仅限此仓库的 Contents 读写凭据，以及至少 12 位的独立备份密码。启用后按分钟检查变更，上传加密的 `memory-hub.mhbak` 到默认分支，也可手动触发。请定期下载并验证恢复。重启时会重新同步一次。备份失败不会阻止本地写入。
- 管理会话、接入测试证据、访问记录与 GitHub 事件在服务重启后重新积累。项目内的任务、交接、进度、报告与记忆保留在本地数据库。GitHub 事件仅展示近期签名推送，不回填历史。

## 开发和分发

执行 `npm test` 运行测试。Windows x64 使用官方 Node.js 24 发行包和 npm 执行 `npm run pack:windows`。如果 node.exe 旁没有对应的 LICENSE，请先设置 NODE_LICENSE_FILE。脚本按白名单复制程序，在暂存目录重新安装锁定的生产依赖，使用 Windows tar.exe 生成 dist 下的 ZIP 和 SHA256SUMS.txt。

本项目采用 [MIT 许可证](../LICENSE)，允许修改和再分发，请保留版权和许可文本。随附的 Node.js、Lucide 等依赖适用各自的许可证，详见免安装包中的 runtime/LICENSE、THIRD_PARTY.md 和依赖目录。
