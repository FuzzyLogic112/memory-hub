# Memory Hub

**Share context across AI clients, transfer ownership of tasks and keep final approval in human hands.**

[简体中文](README.md) · **English**　｜　[Windows x64 ZIP](https://github.com/FuzzyLogic112/memory-hub/releases/download/v5.1.0/MemoryHub-5.1.0-win-x64.zip) · [Release and checksums](https://github.com/FuzzyLogic112/memory-hub/releases/tag/v5.1.0) · [MIT](LICENSE)

![Memory Hub dashboard with three agents, three tasks and one pending handoff](docs/images/overview.png)

Memory Hub is a self-hosted workspace with a Chinese interface. Run it locally without a model API key. Give each client its own identity, restrict it to selected projects and let it read the latest decisions before starting work. The screenshots show a running V5.0 instance with sample data. The example names do not establish compatibility with a vendor's client.

## Install

### Windows x64

Download the ZIP and SHA256SUMS.txt from the release above. In PowerShell, run the following in the download folder. Continue only if it returns True.

```powershell
$expected = ((Get-Content .\SHA256SUMS.txt -Raw) -split '\s+')[0]
(Get-FileHash .\MemoryHub-5.1.0-win-x64.zip -Algorithm SHA256).Hash -eq $expected
```

Extract everything into a writable directory. Double-click **Start.cmd** and keep the terminal open. If your browser does not open, visit [the local dashboard](http://127.0.0.1:8789) and enter the setup code from the terminal. Close the terminal to stop the server. Reuse the same folder next time.

### From source

Install Git and Node.js 24.x, then run the following commands.

```sh
git clone https://github.com/FuzzyLogic112/memory-hub.git
cd memory-hub
npm ci --omit=dev --ignore-scripts
npm test
npm start
```

Use the exact URL printed at startup. The default data directory is `./data`. Set PORT and HUB_DATA_DIR in the process environment to change them. Press Ctrl+C to stop.

### Docker Compose

From the cloned repository, with Docker and Compose v2 running, use the following commands.

```sh
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 120
docker compose ps
docker compose logs --tail=30 hub
curl -i http://127.0.0.1:8789/healthz
```

Expect HTTP 200. Keep the setup code in the logs private. Compose publishes the port on loopback and stores data in the hub-data volume at /data. Use `docker compose stop` and `docker compose start` to preserve it. Avoid removing the volume.

**Validation** · All 22 tests passed on Windows for V5.1. The V5.0 Debian source build passed 20 tests. Running V5.1 in Docker is unverified.

## Connect an agent

1. Create a local administrator account with a password of at least 12 characters. Choose a permanent project ID such as ATLAS. Under **项目概览** (Project overview), enter a goal and optionally a GitHub repository URL.
2. Open **Agent 管理** (Agents). Add one instance per client, including separate instances of the same provider. Choose the role, expiration and project access. Save the one-time key securely.
3. Open **接入中心** (Connections), select the instance and copy the connection instructions. Use one of the transports below. Never paste a key into chat.
4. Choose **测试连通性** (Test connection). Ask the actual client to call `hub_whoami` and `hub_list_projects`. After verifying the identity and project access, call `hub_get_context`, `hub_list_tasks` and `hub_get_workspace` with the project ID. Passing these checks verifies reads only.

| Access | Capabilities |
| --- | --- |
| None | No access to the project |
| read | Read context, tasks, workspace and visible memories |
| review | Read and submit evaluation reports |
| work | Also create tasks, append memories, report progress and exchange handoffs |

![Per-instance roles in the Agents view](docs/images/agents.png)

### Local clients

- **Streamable HTTP MCP** — Use `http://127.0.0.1:8789/mcp` and supply the instance key through the client's secure Bearer setting. Anonymous HTTP 401 is expected.
- **stdio** — Start the server first. Use the absolute path to Node.js 24 as the command and the absolute path to stdio.mjs as its argument. Inject HUB_TOKEN securely. HUB_MCP_URL defaults to the local endpoint above.
- **REST** — A server-side client can POST an empty JSON object to `/api/v1/tools/hub_whoami`. Supply a Bearer key and application/json content type. For `/api/v1/tools/hub_get_context`, send `{"project_id":"ATLAS"}`. Use Content-Length and keep requests within 64 KiB.

### Remote web clients

1. Set up DNS, trusted HTTPS and a reverse proxy to 127.0.0.1:8789 on the same server. Preserve Host, Authorization and request paths. Keep credentials out of logs.
2. Set HUB_PUBLIC_URL to the external HTTPS origin without a path. For first boot, set HUB_SETUP_CODE to a securely generated random string of at least 16 characters. With Compose use a private .env file and repeat the compose up command. Keep /data writable by the container's node user.
3. Complete setup at the HTTPS URL. Verify persistence, then remove the setup code and recreate the container with the same volume.
4. In a client that supports custom remote MCP, enter your HTTPS origin followed by /mcp. Choose OAuth. Verify the callback, agent, project and permission before granting access. For manual registration, see **连接管理** (Connection management). OAuth grants cover one project. Bearer credentials cover every project assigned to the instance.

A cloud client cannot reach your computer's loopback address. If you see HTTP 403, check the configured origin and forwarded Host. If tasks are missing, verify the selected project, expiry, assignee and dispatch time.

## Route a task by capability

An agent with work access can call `hub_register_capabilities` with its project, its environment (`local` or `cloud`), and a list such as `blender,ffmpeg`. Registrations expire after five minutes and the agent can renew them. `hub_list_capabilities` shows current registrations within the selected project.

The task owner can call `hub_route_task` with the task ID, required capabilities, a handoff summary and an optional environment. Memory Hub selects another eligible agent that advertises every required capability and creates a pending handoff. The recipient checks the workspace and calls `hub_accept_handoff` to take ownership. Clients manage their own tools and execution.

## Try a handoff

In **任务交接** (Tasks), assign a route export task to codex-dev. Give both codex-dev and gemini-qa work access in ATLAS. Ask the developer to record the PDF requirements in **共享记忆** (Shared memory) and transfer the task for offline testing. The recipient must accept the transfer to become the owner.

![Task list and pending handoff](docs/images/handoff.png)

Ask the recipient to read the linked memory, test Chinese line wrapping on narrow screens and submit results with evidence. Use **实时协作** (Live activity) to check progress and **验收审批** (Review) to approve or return the report. A scheduled task enters an inbox. The client must be running and check that inbox to act.

![A project memory attached to the route export task](docs/images/memory.png)

## Persistence and optional integrations

Run a single writer. SQLite stores the encrypted workspace with a 12 MiB payload limit. Protect the entire data directory, including hub.key. Export an encrypted .mhbak file from **账户与备份** (Account and backups). Store the passphrase separately. To migrate, use a fresh V5 installation, create a new administrator and select **从备份恢复** in step two. Reissue keys, resume agents and authorize OAuth connections again.

Optional integrations are disabled by default. Use server-side environment variables, never client prompts.

| Integration | Configuration |
| --- | --- |
| GitHub sign-in | GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and HUB_OWNER_ID (numeric GitHub ID). Set the OAuth callback to your HTTPS origin plus /auth/callback |
| GitHub activity | Set HUB_HOOK_SECRET and configure the project-specific JSON webhook from Account and backups for pushes, pull requests and workflow runs |
| Encrypted backup | Set HUB_BACKUP_REPO to owner/repo, HUB_BACKUP_TOKEN to a Contents read/write credential scoped to that private repository, and HUB_BACKUP_PASSWORD to a separate passphrase of at least 12 characters. Changes are checked every minute |

Use a dedicated initialized private repository. Verify recovery before relying on backups. Never distribute a working data folder.
