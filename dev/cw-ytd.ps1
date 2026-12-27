# What CodeWalker reads from a .ytd, as JSON: the independent reader ytd.test.js compares against.
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File cw-ytd.ps1 <list file: one .ytd path per line>
param([string]$List)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$cw = if ($env:CODEWALKER) { $env:CODEWALKER } else { "$env:USERPROFILE\Desktop\FiveM\TOOLS\CodeWalker30_dev47" }
Add-Type -Path (Join-Path $cw 'CodeWalker.Core.dll')

$md5 = [Security.Cryptography.MD5]::Create()
$out = foreach ($file in [IO.File]::ReadAllLines($List)) {
    try {
        $y = New-Object CodeWalker.GameFiles.YtdFile
        $y.Load([IO.File]::ReadAllBytes($file))
        @{
            file = $file
            textures = @($y.TextureDict.Textures.data_items | ForEach-Object {
                    @{ name = $_.Name; width = [int]$_.Width; height = [int]$_.Height; format = ([string]$_.Format) -replace '^D3DFMT_'; levels = [int]$_.Levels; bytes = $_.Data.FullData.Length; hash = [BitConverter]::ToString($md5.ComputeHash($_.Data.FullData, 0, [int]$_.Stride * $_.Height)).Replace('-', '').ToLower() }
                })
        }
    }
    catch { @{ file = $file; error = "$_" } }
}
ConvertTo-Json -InputObject @($out) -Depth 5 -Compress
