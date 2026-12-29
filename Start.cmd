@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
for %%v in (NODE_OPTIONS NODE_PATH HUB_SETUP_CODE HUB_BACKUP_REPO HUB_BACKUP_PASSWORD HUB_BACKUP_TOKEN HUB_OWNER_ID HUB_HOOK_SECRET GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET) do set "%%v="
set "HUB_DATA_DIR=%~dp0data"
set "HUB_BIND=127.0.0.1"
set "PORT=8789"
set "HUB_PUBLIC_URL=http://127.0.0.1:8789"
"%~dp0runtime\node.exe" host.mjs --open
if errorlevel 1 pause
