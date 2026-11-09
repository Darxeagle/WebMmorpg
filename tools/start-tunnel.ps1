<#
Throwaway Cloudflare quick tunnel in front of the local game server (localhost:5000).

NOT the main deploy path (see ITCH_DEPLOY.md): the real server lives behind a permanent named tunnel
(webrpg.darxeagle.com, a Windows service, see C:\Tools\cloudflared\config.yml). Use this only to let someone outside
your network reach your local server for a while. Quick tunnel URLs are random and change every time cloudflared restarts.

The old version of this script also rewrote WEBRPG_SERVER_URL in the browser client's index.html. That client is gone;
the Godot client takes its server from the command line instead, so this just starts the tunnel and prints how to
point the client at it.
#>

$ErrorActionPreference = "Stop"

$cloudflaredExe = "C:\Tools\cloudflared\cloudflared.exe"
$logFile = "C:\Tools\cloudflared\tunnel.log"
$outFile = "C:\Tools\cloudflared\tunnel-out.log"

if (-not (Test-Path $cloudflaredExe)) {
    throw "cloudflared.exe not found at $cloudflaredExe"
}

# Stop any tunnel already running from a previous call so we don't pick up a stale URL from an old log.
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
Remove-Item $logFile -ErrorAction SilentlyContinue
Remove-Item $outFile -ErrorAction SilentlyContinue

Start-Process -FilePath $cloudflaredExe -ArgumentList "tunnel", "--url", "http://localhost:5000" `
    -RedirectStandardError $logFile -RedirectStandardOutput $outFile -NoNewWindow

Write-Host "Waiting for cloudflared to assign a tunnel URL..."
$tunnelUrl = $null
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline) {
    if (Test-Path $logFile) {
        $match = Select-String -Path $logFile -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($match) {
            $tunnelUrl = $match.Matches[0].Value
            break
        }
    }
    Start-Sleep -Milliseconds 500
}

if (-not $tunnelUrl) {
    throw "Timed out waiting for cloudflared to report a tunnel URL - check $logFile"
}

Write-Host "Tunnel URL: $tunnelUrl"
Write-Host "Point the Godot client at it:"
Write-Host "  godot --path clientGodot -- --server=$tunnelUrl --static=<origin serving /maps and /art-cache>"
