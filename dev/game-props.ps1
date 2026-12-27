# Copies two props of the game into -Out, and makes a drawable dictionary of each, for the in-game rewrite tests. They are Rockstar's: never commit them.
param([Parameter(Mandatory)][string]$CodeWalker, [Parameter(Mandatory)][string]$Out, [string]$Game = 'C:\Program Files\Rockstar Games\Grand Theft Auto V Legacy')
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $CodeWalker 'CodeWalker.Core.dll')
[CodeWalker.GameFiles.GTA5Keys]::LoadFromPath($Game, $null)
$man = New-Object CodeWalker.GameFiles.RpfManager
$man.Init($Game, [Action[string]] { }, [Action[string]] { }, $false, $false)
$wanted = 'prop_barrel_01a.ydr', 'prop_roadcone02a.ydr', 'prop_postbox_01a.yft', 'prop_bin_05a.yft', 'prop_walllight_ld_01.yft'
$found = @{}
foreach ($rpf in $man.AllRpfs) { foreach ($e in $rpf.AllEntries) { if ($wanted -contains $e.NameLower) { $found[$e.NameLower] = $e } } }
New-Item -ItemType Directory -Force $Out | Out-Null
foreach ($name in $wanted) {
    $e = $found[$name]
    if (-not $e) { throw "$name is not in the game files" }
    $data = [CodeWalker.GameFiles.ResourceBuilder]::Compress($e.File.ExtractFile($e))
    [IO.File]::WriteAllBytes((Join-Path $Out $name), [CodeWalker.GameFiles.ResourceBuilder]::AddResourceHeader($e, $data))
}
# a map whose occluder mesh is one quad, for move-occluder.js to stand up
$source = foreach ($rpf in $man.AllRpfs) { foreach ($e in $rpf.AllEntries) { if ($e.NameLower -match 'occl.*\.ymap$') { $e } } }
$mesh = $source | Where-Object {
    $y = New-Object CodeWalker.GameFiles.YmapFile
    $data = [CodeWalker.GameFiles.ResourceBuilder]::Compress($_.File.ExtractFile($_))
    $y.Load([CodeWalker.GameFiles.ResourceBuilder]::AddResourceHeader($_, $data))
    $y.OccludeModels -and $y.OccludeModels[0]._OccludeModel.dataSize -eq 54
} | Select-Object -First 1
if (-not $mesh) { throw 'no map with an occluder mesh in the game files' }
$data = [CodeWalker.GameFiles.ResourceBuilder]::Compress($mesh.File.ExtractFile($mesh))
[IO.File]::WriteAllBytes((Join-Path $Out 'occluder_quad.ymap'), [CodeWalker.GameFiles.ResourceBuilder]::AddResourceHeader($mesh, $data))
$tex = Join-Path $Out 'textures'
New-Item -ItemType Directory -Force $tex | Out-Null
# two dictionaries with a drawable of their own each, without collision
foreach ($p in @(@('quack_pack_a', 'quack_d1', 'prop_barrel_01a'), @('quack_pack_b', 'quack_d2', 'prop_roadcone02a'))) {
    $file, $drawable, $model = $p
    $y = New-Object CodeWalker.GameFiles.YdrFile; $y.Load([IO.File]::ReadAllBytes((Join-Path $Out "$model.ydr")))
    $x = New-Object Xml.XmlDocument; $x.LoadXml([CodeWalker.GameFiles.YdrXml]::GetXml($y, $tex))
    $doc = New-Object Xml.XmlDocument
    $item = $doc.AppendChild($doc.CreateElement('DrawableDictionary')).AppendChild($doc.CreateElement('Item'))
    foreach ($c in @($x.DocumentElement.ChildNodes)) { if ($c.Name -ne 'Bounds') { [void]$item.AppendChild($doc.ImportNode($c, $true)) } }
    $item.SelectSingleNode('Name').InnerText = $drawable
    [IO.File]::WriteAllBytes((Join-Path $Out "$file.ydd"), [CodeWalker.GameFiles.XmlYdd]::GetYdd($doc, $tex).Save())
}

# the barrel once more: 1.5 m further east, with a second set of texture coordinates, so its one shader meets two layouts
$y = New-Object CodeWalker.GameFiles.YdrFile; $y.Load([IO.File]::ReadAllBytes((Join-Path $Out 'prop_barrel_01a.ydr')))
$x = New-Object Xml.XmlDocument; $x.LoadXml([CodeWalker.GameFiles.YdrXml]::GetXml($y, $tex))
foreach ($vb in $x.SelectNodes('//VertexBuffer')) {
    $layout = $vb.SelectSingleNode('Layout')
    $names = @($layout.ChildNodes | ForEach-Object Name)
    $uv = [array]::IndexOf($names, 'TexCoord0')
    if ($uv -lt 0 -or $names -contains 'TexCoord1') { throw 'prop_barrel_01a has another vertex layout than expected' }
    [void]$layout.InsertAfter($x.CreateElement('TexCoord1'), $layout.ChildNodes[$uv])
    $data = $vb.SelectSingleNode('Data')
    if (-not $data) { $data = $vb.SelectSingleNode('Data2') }
    $rows = foreach ($row in $data.InnerText.Trim() -split "`n") {
        $cells = [Collections.Generic.List[string]]($row.Trim() -split '\s{2,}')
        $p = $cells[0] -split ' '
        $p[0] = ([double]::Parse($p[0], [Globalization.CultureInfo]::InvariantCulture) + 1.5).ToString([Globalization.CultureInfo]::InvariantCulture)
        $cells[0] = $p -join ' '
        $cells.Insert($uv + 1, $cells[$uv])
        $cells -join '   '
    }
    $data.InnerText = "`n" + ($rows -join "`n") + "`n"
}
foreach ($n in $x.SelectNodes('//BoundingBoxMin|//BoundingBoxMax|//BoundingSphereCenter|//BoundingBoxCenter')) {
    $n.SetAttribute('x', ([double]::Parse($n.GetAttribute('x'), [Globalization.CultureInfo]::InvariantCulture) + 1.5).ToString([Globalization.CultureInfo]::InvariantCulture))
}
[IO.File]::WriteAllBytes((Join-Path $Out 'quack_layout_b.ydr'), [CodeWalker.GameFiles.XmlYdr]::GetYdr($x, $tex).Save())


