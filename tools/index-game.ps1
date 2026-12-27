# Lists the map files GTA V itself ships, so the tool can label streamed files that replace one of them.
# Needs CodeWalker and a GTA V install. Only file names are written, to the resource's data folder.
#   powershell.exe -ExecutionPolicy Bypass -File tools\index-game.ps1 -Game "C:\...\Grand Theft Auto V" -CodeWalker "C:\...\CodeWalker"
param(
    [Parameter(Mandatory)][string]$Game,
    [string]$CodeWalker = $env:CODEWALKER,
    [string]$Out
)
$ErrorActionPreference = 'Stop'
if (-not $Out) { $Out = Join-Path $PSScriptRoot '..\Quack-ConflictTool\data\basegame.txt' }
Add-Type -Path (Join-Path $CodeWalker 'CodeWalker.Core.dll')
[CodeWalker.GameFiles.GTA5Keys]::LoadFromPath($Game, $null)
$man = New-Object CodeWalker.GameFiles.RpfManager
$man.Init($Game, [Action[string]] { }, [Action[string]] { param($m) Write-Warning $m }, $false, $false)

$names = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($rpf in $man.AllRpfs) {
    foreach ($entry in $rpf.AllEntries) {
        if ($entry.NameLower -match '\.(ymap|ytyp|ybn|ytd|ydr|ydd|yft)$') { [void]$names.Add($entry.NameLower) }
    }
}
if (-not $names.Count) { throw 'no map files found: is -Game the folder that holds GTA5.exe?' }
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
[IO.File]::WriteAllLines($Out, [string[]]($names | Sort-Object))
"$($names.Count) names written to $Out"

# the surface names, in the order collision numbers them
foreach ($p in 'update\update.rpf\common\data\materials\materials.dat', 'common.rpf\data\materials\materials.dat') {
    $text = $man.GetFileUTF8Text($p)
    if ($text) { break }
}
$surfaces = @($text -split "`n" | Where-Object { $_ -notmatch '^\s*#' } | ForEach-Object { , @($_.Trim() -split '\s+') } |
        Where-Object { $_.Count -gt 3 } | ForEach-Object { $_[0] })
if ($surfaces.Count) {
    [IO.File]::WriteAllLines((Join-Path (Split-Path $Out) 'materials.txt'), [string[]]$surfaces)
    "$($surfaces.Count) surface names written"
}
