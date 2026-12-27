# What CodeWalker reads from a .ymap, .ytyp or .ybn (XML only), as JSON: the independent reader the tests compare against.
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File cw-check.ps1 <file> [more files]
param([switch]$Xml, [switch]$Build, [Parameter(ValueFromRemainingArguments)][string[]]$Files)
# -Xml gives everything CodeWalker reads (its XML export) instead of the summary
$ErrorActionPreference = 'Stop'
$cw = if ($env:CODEWALKER) { $env:CODEWALKER } else { "$env:USERPROFILE\Desktop\FiveM\TOOLS\CodeWalker30_dev47" }
Add-Type -Path (Join-Path $cw 'CodeWalker.Core.dll')

function V($v) { , @([double]$v.X, [double]$v.Y, [double]$v.Z) }
# -Build: each <name>.ybn.xml is turned into <name>.ybn, for the tests
if ($Build) {
    foreach ($file in $Files) {
        $doc = New-Object Xml.XmlDocument
        $doc.Load($file)
        [IO.File]::WriteAllBytes(($file -replace '\.xml$', ''), [CodeWalker.GameFiles.XmlMeta]::GetYbnData($doc))
    }
    return
}
$out = foreach ($file in $Files) {
    $bytes = [IO.File]::ReadAllBytes($file)
    if ($file -like '*.ymap') {
        $y = New-Object CodeWalker.GameFiles.YmapFile
        $y.Load($bytes)
        if ($Xml) { $name = ''; @{ file = $file; xml = [CodeWalker.GameFiles.MetaXml]::GetXml($y, [ref]$name) }; continue }
        @{
            file = $file
            entities = @($y.AllEntities | Where-Object { $_ } | ForEach-Object {
                    $e = $_._CEntityDef
                    @{ a = [uint32]$e.archetypeName.Hash; p = (V $e.position); g = [uint32]$e.guid; mlo = [bool]$_.IsMlo }
                })
            boxes = @($y.BoxOccluders | Where-Object { $_ } | ForEach-Object {
                    $q = $_.Orientation
                    @{ c = (V $_.Position); size = (V $_.Size); q = @([double]$q.X, [double]$q.Y, [double]$q.Z, [double]$q.W) }
                })
        }
    }
    elseif ($file -like '*.ybn') {
        $b = New-Object CodeWalker.GameFiles.YbnFile
        $b.Load($bytes)
        @{ file = $file; xml = [CodeWalker.GameFiles.YbnXml]::GetXml($b) }
    }
    else {
        $t = New-Object CodeWalker.GameFiles.YtypFile
        $t.Load($bytes)
        if ($Xml) { $name = ''; @{ file = $file; xml = [CodeWalker.GameFiles.MetaXml]::GetXml($t, [ref]$name) }; continue }
        @{ file = $file; archetypes = @($t.AllArchetypes | ForEach-Object { [uint32]$_.Hash.Hash }) }
    }
}
ConvertTo-Json -InputObject @($out) -Depth 6 -Compress
