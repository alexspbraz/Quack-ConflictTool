# Creates the local test server e2e.py uses, next to the repository: the official recommended FXServer build,
# the basic resources from citizenfx/cfx-server-data and a Python environment. Nothing is replaced if present.
# Afterwards put a key from https://portal.cfx.re/servers/registration-keys in data\license.cfg.
param([string]$Root = (Join-Path $PSScriptRoot '..\..\..\_testserver'))
$ErrorActionPreference = 'Stop'
$dl = Join-Path $Root 'download'
New-Item -ItemType Directory -Force $dl, (Join-Path $Root 'data\resources') | Out-Null

if (-not (Test-Path (Join-Path $Root 'server\FXServer.exe'))) {
    $v = Invoke-RestMethod 'https://changelogs-live.fivem.net/api/changelog/versions/win32/server'
    Invoke-WebRequest $v.recommended_download -OutFile (Join-Path $dl 'server.zip')
    Expand-Archive (Join-Path $dl 'server.zip') (Join-Path $Root 'server')
}
if (-not (Test-Path (Join-Path $Root 'data\resources\[managers]'))) {
    git clone --depth 1 https://github.com/citizenfx/cfx-server-data (Join-Path $dl 'cfx-server-data')
    foreach ($d in '[managers]', '[gamemodes]') {
        Copy-Item -LiteralPath (Join-Path $dl "cfx-server-data\resources\$d") (Join-Path $Root 'data\resources') -Recurse
    }
}
if (-not (Test-Path (Join-Path $Root 'venv'))) {
    python -m venv (Join-Path $Root 'venv')
    & (Join-Path $Root 'venv\Scripts\python.exe') -m pip install -q lupa websocket-client
}
$key = Join-Path $Root 'data\license.cfg'
if (-not (Test-Path $key)) { Set-Content $key 'set sv_licenseKey ""' }
"ready: $((Resolve-Path $Root).Path)"
