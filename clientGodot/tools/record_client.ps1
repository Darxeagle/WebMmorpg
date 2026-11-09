# Starts the client straight in the world (`-- --enter`, needs a stored login and a running server) and records it with Godot's own movie writer
# (`--write-movie`, fixed 30 fps): the picture comes from the engine, so it works with the window covered or minimized.
# The recording ends when the game window is closed; the AVI is then also converted to an mp4 next to it (ffmpeg, if found).
#
#   powershell -File clientGodot/tools/record_client.ps1 [-Character <name>] [-Out <file.avi>] [-Fps 30]
#
# Output default: clientGodot/tools/out_rec/rec_<time>.avi (git-ignored).
param(
	[string]$Character = "",
	[string]$Out = "",
	[int]$Fps = 30,
	[string]$Godot = "C:\Tools\Godot\Godot_v4.7.2-stable_win64.exe"
)

$project = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if ($Out -eq "") {
	$dir = Join-Path $PSScriptRoot "out_rec"
	New-Item -ItemType Directory -Force $dir | Out-Null
	$Out = Join-Path $dir ("rec_{0:yyyyMMdd_HHmmss}.avi" -f (Get-Date))
}
$enter = if ($Character -ne "") { "--enter=$Character" } else { "--enter" }
"recording -> $Out (close the game window to stop)"
$game = Start-Process -FilePath $Godot -ArgumentList @("--path", "`"$(Join-Path $project 'clientGodot')`"", "--write-movie", "`"$Out`"", "--fixed-fps", "$Fps", "--", $enter) -PassThru
$game.WaitForExit()

$ffmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
if (-not $ffmpeg) { $ffmpeg = Join-Path $env:LOCALAPPDATA "ffmpeg\bin\ffmpeg.exe" }
if ((Test-Path $ffmpeg) -and (Test-Path $Out)) {
	$mp4 = [System.IO.Path]::ChangeExtension($Out, ".mp4")
	& $ffmpeg -hide_banner -loglevel error -y -i $Out -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p $mp4
	"saved $mp4"
} else { "saved $Out" }
