<#
Moves develop to release: the committed state of `develop` (server + clientJS + the shared data they need) becomes the running
release stack in Docker (release/docker-compose.yml: game server :5000, client host :8080, the Telegram bot), which every published client connects to.

  powershell -File release/publish.ps1            publish develop
  powershell -File release/publish.ps1 -Rollback  put the previous images back (database migrations are NOT undone)
  powershell -File release/publish.ps1 -Status    what is running, which commit

What it does, in order:
  1. `release` branch := develop (a pointer; nobody commits to it). Only COMMITTED work is published.
  2. clean export of that commit (git archive) into .claude/temp/release/src: the images never see untracked or half-edited files.
  3. the old images are kept as :previous, new ones built (webrpg-server, webrpg-client, webrpg-bot) and tagged :release and :<commit>.
  4. database: the idempotent EF migration script of that commit is applied to database `webrpg` (postgres container).
  5. `docker compose up -d` recreates server + client + bot; health checks on :5000 and :8080.
The secrets and settings are taken from `dotnet user-secrets` (server/src) into this process only; none is ever printed or written to a file:
  Telegram:BotToken -> TELEGRAM_BOT_TOKEN (server and bot)           Bot:InternalSecret -> BOT_INTERNAL_SECRET (server and bot, >= 32 characters)
  Bot:Username -> BOT_USERNAME                                        Engagement:Mode -> ENGAGEMENT_MODE (off | allowlist | on; unset = off)
  Engagement:AllowlistTelegramIds -> ENGAGEMENT_ALLOWLIST             Engagement:BannerEnabled -> ENGAGEMENT_BANNER_ENABLED
  Engagement:AllowSuffices -> ENGAGEMENT_ALLOW_SUFFICES
  Jwt:Secret -> JWT_SECRET (server; signs the players' login tokens, >= 32 characters)
A key that is not set stays empty, and release/docker-compose.yml turns an empty value into the server's default. Jwt:Secret is the exception: the
release server refuses to start without a good one, so when it is missing or shorter than 32 characters (or the public placeholder) the script generates
48 random bytes (base64), stores them in `dotnet user-secrets` of server/src and uses them. A new secret logs every player out once (old tokens stop verifying).
#>
param([switch]$Rollback, [switch]$Status)

$ErrorActionPreference = 'Stop'
$repo = (& git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
Set-Location $repo
$compose = @('compose', '-p', 'webrpg-release', '-f', 'release/docker-compose.yml')

function Run {
    & $args[0] @($args | Select-Object -Skip 1)
    if ($LASTEXITCODE -ne 0) { throw "failed: $($args -join ' ') (exit $LASTEXITCODE)" }
}
function Http([string]$Method, [string]$Url) {
    $args = @{ Uri = $Url; Method = $Method; UseBasicParsing = $true; TimeoutSec = 10 }
    if ($Method -eq 'POST') { $args.Body = '{"initData":"x"}'; $args.ContentType = 'application/json' } # a GET must not carry a body
    try { return [int](Invoke-WebRequest @args).StatusCode }
    catch { if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode } else { return 0 } }
}
function WaitHealthy {
    # server: POST /api/auth/telegram answers 401 (bad initData) when it is up with a bot token, 503 without one; client: /play/ is 200.
    $serverOk = $false; $clientOk = $false
    for ($i = 0; $i -lt 60 -and -not ($serverOk -and $clientOk); $i++) {
        $s = Http 'POST' 'http://localhost:5000/api/auth/telegram'
        $serverOk = $s -in 401, 503
        $clientOk = (Http 'GET' 'http://localhost:8080/play/') -eq 200
        if (-not ($serverOk -and $clientOk)) { Start-Sleep -Seconds 2 }
    }
    Write-Host ("server :5000 {0}, client :8080 {1}, telegram login {2}" -f $(if ($serverOk) { 'up' } else { 'DOWN' }), $(if ($clientOk) { 'up' } else { 'DOWN' }), $(if ($s -eq 401) { 'enabled' } else { 'DISABLED (no bot token)' }))
    if (-not ($serverOk -and $clientOk)) { throw 'the release stack did not come up: docker logs webrpg-release-server-1' }
}
function Quiet([scriptblock]$Cmd) {
    # a native command's stderr is an error record in Windows PowerShell 5.1: under -Stop even a redirected, expected failure would throw
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & $Cmd *> $null; return ($LASTEXITCODE -eq 0) } finally { $ErrorActionPreference = $old }
}
function UserSecret([string]$Name) {
    # `dotnet user-secrets list` prints one line per secret: "<key> = <value>" (listed once, the first time). The value is returned
    # (empty when the key is not set) for the environment of this process only; it is never printed.
    if ($null -eq $script:SecretLines) {
        $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $script:SecretLines = @(& dotnet user-secrets list --project server/src 2>$null)
        $ErrorActionPreference = $old
    }
    $key = '^' + [regex]::Escape($Name) + '\s*='
    $line = $script:SecretLines | Where-Object { $_ -match $key } | Select-Object -First 1
    if ($line) { return ($line -replace ($key + '\s*'), '').Trim() }
    return ''
}

if (-not (Quiet { docker info })) { throw 'Docker is not running: start Docker Desktop first' }

if ($Status) {
    Run docker ps --filter 'name=webrpg-release' --filter 'name=webmmorpg-postgres' --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
    Run docker images 'webrpg-*' --format 'table {{.Repository}}\t{{.Tag}}\t{{.CreatedSince}}'
    Write-Host ("release branch: " + (& git rev-parse --short release 2>$null) + "  develop: " + (& git rev-parse --short develop))
    exit 0
}

$env:TELEGRAM_BOT_TOKEN = UserSecret 'Telegram:BotToken'
if (-not $env:TELEGRAM_BOT_TOKEN) { Write-Warning 'no Telegram:BotToken in dotnet user-secrets: Telegram login will be disabled on the release server' }
# The key that signs the players' login tokens. The release server refuses a missing, short or placeholder one, and the placeholder in appsettings.json is public,
# so a bad one is replaced by a generated one stored in user-secrets (the next publishes reuse it). The value is never printed: `dotnet user-secrets set` echoes
# what it stores, so Quiet drops its output.
$env:JWT_SECRET = UserSecret 'Jwt:Secret'
if (([string]$env:JWT_SECRET).Length -lt 32 -or ([string]$env:JWT_SECRET).StartsWith('CHANGE_THIS')) {
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $bytes = New-Object byte[] 48; $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $newJwtSecret = [Convert]::ToBase64String($bytes)
    if (-not (Quiet { dotnet user-secrets set 'Jwt:Secret' $newJwtSecret --project server/src })) { throw 'could not store the generated Jwt:Secret in dotnet user-secrets (server/src): nothing was changed' }
    $env:JWT_SECRET = $newJwtSecret
    Write-Warning 'Jwt:Secret in dotnet user-secrets was missing or shorter than 32 characters: a new one was generated and stored. Every player is logged out once (old login tokens no longer verify).'
}
# The bot engagement settings (docker-compose.yml turns an empty value into the server's default; a value is never printed).
$env:BOT_INTERNAL_SECRET = UserSecret 'Bot:InternalSecret'
$env:BOT_USERNAME = UserSecret 'Bot:Username'
$env:ENGAGEMENT_MODE = UserSecret 'Engagement:Mode'
$env:ENGAGEMENT_ALLOWLIST = UserSecret 'Engagement:AllowlistTelegramIds'
$env:ENGAGEMENT_BANNER_ENABLED = UserSecret 'Engagement:BannerEnabled'
$env:ENGAGEMENT_ALLOW_SUFFICES = UserSecret 'Engagement:AllowSuffices'
if (([string]$env:BOT_INTERNAL_SECRET).Length -lt 32) { Write-Warning 'Bot:InternalSecret in dotnet user-secrets is missing or shorter than 32 characters: /internal/bot answers 503 and the bot cannot report Starts to the game server' }

if ($Rollback) {
    foreach ($img in 'webrpg-server', 'webrpg-client', 'webrpg-bot') {
        if (-not (Quiet { docker image inspect "${img}:previous" })) {
            if ($img -eq 'webrpg-bot') { continue } # the bot is stateless and was added later: an older release has no previous bot image, the current one stays
            throw "no ${img}:previous image to roll back to"
        }
        Run docker tag "${img}:previous" "${img}:release"
    }
    Run docker @compose up -d
    WaitHealthy
    Write-Host 'rolled back to the previous images (the release branch still points at the rolled-back commit)'
    exit 0
}

$dirty = & git status --porcelain --untracked-files=no | Where-Object { $_ -notmatch '\.claude/launch\.json' }
if ($dirty) { Write-Warning "uncommitted changes are NOT published (only the commit of develop is):`n$($dirty -join "`n")" }

$sha = (& git rev-parse --short develop).Trim()
Run git branch -f release develop
Write-Host "release := develop @ $sha"

$src = Join-Path $repo '.claude/temp/release/src'
if (Test-Path $src) { Remove-Item -Recurse -Force $src }
New-Item -ItemType Directory -Force $src | Out-Null
$tar = Join-Path $repo '.claude/temp/release/src.tar'
Run git archive --format=tar -o $tar release
Run (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $tar -C $src # bsdtar: a GNU tar on PATH (Git for Windows) reads "C:" as a remote host
Remove-Item $tar

foreach ($img in 'webrpg-server', 'webrpg-client', 'webrpg-bot') {
    if (Quiet { docker image inspect "${img}:release" }) { Run docker tag "${img}:release" "${img}:previous" }
}
Run docker build -f "$src/release/Dockerfile.server" -t webrpg-server:release -t "webrpg-server:$sha" $src
Run docker build -f "$src/release/Dockerfile.client" --build-arg "BUILD_SHA=$sha" -t webrpg-client:release -t "webrpg-client:$sha" $src
Run docker build -f "$src/release/Dockerfile.bot" -t webrpg-bot:release -t "webrpg-bot:$sha" $src

# Database: the server never migrates by itself. The script is idempotent (it skips what __EFMigrationsHistory already lists).
$sql = Join-Path $repo '.claude/temp/release/migrate.sql'
Run dotnet restore "$src/server/src" --verbosity quiet
Run dotnet ef migrations script --idempotent --project "$src/server/src" -o $sql
Get-Content -Raw $sql | & docker exec -i webmmorpg-postgres-1 psql -U webrpg -d webrpg -v ON_ERROR_STOP=1 -q -o NUL
if ($LASTEXITCODE -ne 0) { throw 'applying the migrations failed (the old release is still running)' }

Run docker @compose up -d
WaitHealthy
Write-Host "published $sha (rollback: release/publish.ps1 -Rollback)"
