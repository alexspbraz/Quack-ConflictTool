# Builds test resources whose map files are written by CodeWalker, not by this project's own code.
# Run with Windows PowerShell (CodeWalker.Core is .NET Framework):
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File dev\make-fixtures.ps1 [-CodeWalker <folder>]
# -InGame writes maps that are safe to stream into a real client, around the airport runway, into -Out:
# no made-up interiors or fake textures, which the game could crash on.
param([string]$CodeWalker = "$env:USERPROFILE\Desktop\FiveM\TOOLS\CodeWalker30_dev47", [switch]$InGame, [string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $CodeWalker 'CodeWalker.Core.dll')
if (-not $Out) { $Out = Join-Path $PSScriptRoot 'fixtures\resources' }
$origin = if ($InGame) { @(-1336, -3044, 13) } else { @(0, 0, 0) }
function At($v) { , @(($v[0] + $origin[0]), ($v[1] + $origin[1]), ($v[2] + $origin[2])) }
# only the folders this script makes
'map_a', 'map_b', 'map_c', 'lights' | ForEach-Object { $d = Join-Path $Out $_; if (Test-Path $d) { Remove-Item -Recurse -Force $d } }

function Build($xml) {
    $doc = New-Object System.Xml.XmlDocument
    $doc.LoadXml($xml)
    $data = [CodeWalker.GameFiles.XmlMeta]::GetData($doc, [CodeWalker.GameFiles.MetaFormat]::RSC, '')
    if (-not $data) { throw 'CodeWalker returned no data' }
    , $data
}
function Put($rel, [byte[]]$bytes) {
    $file = Join-Path $out $rel
    New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
    [IO.File]::WriteAllBytes($file, $bytes)
}
function Text($rel, $text) { Put $rel ([Text.Encoding]::UTF8.GetBytes($text)) }

function Vec($tag, $v) { "<$tag x=`"$($v[0])`" y=`"$($v[1])`" z=`"$($v[2])`" />" }
function Entity($arch, $pos, $guid, [switch]$Mlo) {
    # trees are not objects a script can count; in game a bench stands in for them
    if ($InGame -and $arch -eq 'prop_tree_01') { $arch = 'prop_bench_01a' }
    if ($Mlo -and $InGame) { return '' }
    # offsets are a metre up for the offline tests; in the game a prop's base belongs on the ground
    if ($InGame) { $pos = @($pos[0], $pos[1], ($pos[2] - 1)) }
    $pos = At $pos
    $type = if ($Mlo) { 'CMloInstanceDef' } else { 'CEntityDef' }
    $extra = if ($Mlo) { '<groupId value="0" /><floorId value="0" /><defaultEntitySets /><numExitPortals value="1" /><MLOInstflags value="0" />' } else { '' }
    "<Item type=`"$type`"><archetypeName>$arch</archetypeName><flags value=`"32`" /><guid value=`"$guid`" />$(Vec position $pos)<rotation x=`"0`" y=`"0`" z=`"0`" w=`"1`" /><scaleXY value=`"1`" /><scaleZ value=`"1`" /><parentIndex value=`"-1`" /><lodDist value=`"100`" /><childLodDist value=`"0`" /><lodLevel>LODTYPES_DEPTH_ORPHANHD</lodLevel><numChildren value=`"0`" /><priorityLevel>PRI_REQUIRED</priorityLevel><extensions /><ambientOcclusionMultiplier value=`"255`" /><artificialAmbientOcclusion value=`"255`" /><tintValue value=`"0`" />$extra</Item>"
}
# box occluder values are stored as metres * 4. The rotation is a (cos, sin) pair scaled to 32767, in the
# fields CodeWalker names iSinZ and iCosZ
function Occluder($centre, $size, $angle = 0) {
    $centre = At $centre
    $c = [math]::Round([math]::Cos($angle * [math]::PI / 180) * 32767)
    $s = [math]::Round([math]::Sin($angle * [math]::PI / 180) * 32767)
    "<Item><iCenterX value=`"$($centre[0]*4)`" /><iCenterY value=`"$($centre[1]*4)`" /><iCenterZ value=`"$($centre[2]*4)`" /><iCosZ value=`"$s`" /><iLength value=`"$($size[0]*4)`" /><iWidth value=`"$($size[1]*4)`" /><iHeight value=`"$($size[2]*4)`" /><iSinZ value=`"$c`" /></Item>"
}
function Ymap($name, $entities, $occluders = '', $content = 65) {
    Build "<?xml version=`"1.0`"?><CMapData><name>$name</name><parent /><flags value=`"0`" /><contentFlags value=`"$content`" />$(Vec streamingExtentsMin (At (-500,-500,-500)))$(Vec streamingExtentsMax (At (500,500,500)))$(Vec entitiesExtentsMin (At (0,0,0)))$(Vec entitiesExtentsMax (At (200,200,30)))<entities>$entities</entities><containerLods /><boxOccluders>$occluders</boxOccluders><occludeModels /><physicsDictionaries /><instancedData><ImapLink /><PropInstanceList /><GrassInstanceList /></instancedData><timeCycleModifiers /><carGenerators /><LODLightsSOA><direction /><falloff /><falloffExponent /><timeAndStateFlags /><hash /><coneInnerAngle /><coneOuterAngleOrCapExt /><coronaIntensity /></LODLightsSOA><DistantLODLightsSOA><position /><RGBI /><numStreetLights value=`"0`" /><category value=`"0`" /></DistantLODLightsSOA><block><version value=`"0`" /><flags value=`"0`" /><name>x</name><exportedBy>x</exportedBy><owner>x</owner><time>x</time></block></CMapData>"
}
function Archetype($name, $half, [switch]$Mlo, [switch]$Prop, [string]$Dict, [switch]$Fragment) {
    if ($Mlo -and $InGame) { return '' }
    $type = if ($Mlo) { 'CMloArchetypeDef' } else { 'CBaseArchetypeDef' }
    # portal corners are an array of vectors, which writers easily get wrong
    $portal = '<Item><roomFrom value="0" /><roomTo value="1" /><flags value="0" /><mirrorPriority value="0" /><opacity value="0" /><audioOcclusion value="0" /><corners><Item>1, 2, 3, 0</Item><Item>4, 5, 6, 0</Item><Item>7, 8, 9, 0</Item><Item>10, 11, 12, 0</Item></corners><attachedObjects /></Item>'
    $extra = if ($Mlo) { "<mloFlags value=`"0`" /><entities /><rooms /><portals>$portal</portals><entitySets /><timeCycleModifiers />" } else { '' }
    # -Prop: a movable object with the collision inside its model, which a script can then find
    $flags = if ($Prop -or $Fragment) { 131072 } else { 0 }
    $physics = if ($Prop) { $name } else { '' }
    $asset = if ($Dict) { 'ASSET_TYPE_DRAWABLEDICTIONARY' } elseif ($Fragment) { 'ASSET_TYPE_FRAGMENT' } else { 'ASSET_TYPE_DRAWABLE' }
    "<Item type=`"$type`"><lodDist value=`"100`" /><flags value=`"$flags`" /><specialAttribute value=`"0`" />$(Vec bbMin (-$half,-$half,0))$(Vec bbMax ($half,$half,4))$(Vec bsCentre (0,0,2))<bsRadius value=`"10`" /><hdTextureDist value=`"15`" /><name>$name</name><textureDictionary /><clipDictionary /><drawableDictionary>$Dict</drawableDictionary><physicsDictionary>$physics</physicsDictionary><assetType>$asset</assetType><assetName>$name</assetName><extensions />$extra</Item>"
}
function Ytyp($name, $archetypes) {
    Build "<?xml version=`"1.0`"?><CMapTypes><extensions /><archetypes>$archetypes</archetypes><name>$name</name><dependencies /><compositeEntityTypes /></CMapTypes>"
}
function Ybn($min, $max) {
    $min = At $min; $max = At $max
    $c = 0..2 | ForEach-Object { ($min[$_] + $max[$_]) / 2 }
    $doc = "<?xml version=`"1.0`"?><BoundsFile><Bounds type=`"Box`">$(Vec BoxMin $min)$(Vec BoxMax $max)$(Vec BoxCenter $c)$(Vec SphereCenter $c)<SphereRadius value=`"20`" /><Margin value=`"0.04`" /><Volume value=`"1`" />$(Vec Inertia (1,1,1))<MaterialIndex value=`"0`" /><MaterialColourIndex value=`"0`" /><ProceduralID value=`"0`" /><RoomID value=`"0`" /><PedDensity value=`"0`" /><UnkFlags value=`"0`" /><PolyFlags value=`"0`" /><UnkType value=`"1`" /></Bounds></BoundsFile>"
    $x = New-Object System.Xml.XmlDocument
    $x.LoadXml($doc)
    , [CodeWalker.GameFiles.XmlMeta]::GetYbnData($x)
}

# a geometry bound: a floor and a wall, as two copies of one name that differ, so the game's choice shows
# typed: a bare -1 arrives as text, and as text it is greater than 0
function Mesh([int]$height, [int]$side, [int]$east = 40, [int]$north = 90, [int]$up = 0) {
    $c = At ($east, $north, $up)
    $verts = @(@(-5,-5,0), @(5,-5,0), @(5,5,0), @(-5,5,0), @(-5,(5*$side),$height), @(5,(5*$side),$height)) | ForEach-Object { "$($_[0]), $($_[1]), $(($_[2] - $height / 2))" }
    $tri = { param($m, $a, $b, $d) "<Triangle m=`"$m`" v1=`"$a`" v2=`"$b`" v3=`"$d`" f1=`"0`" f2=`"0`" f3=`"0`" />" }
    $polys = (& $tri 0 0 1 2) + (& $tri 0 0 2 3) + $(if ($side -gt 0) { (& $tri 1 3 2 5) + (& $tri 1 3 5 4) } else { (& $tri 1 0 1 5) + (& $tri 1 0 5 4) })
    $material = { param($type) "<Item><Type value=`"$type`" /><ProceduralID value=`"0`" /><RoomID value=`"0`" /><PedDensity value=`"0`" /><Flags>NONE</Flags><MaterialColourIndex value=`"0`" /><Unk value=`"0`" /></Item>" }
    $box = "$(Vec BoxMin @(($c[0]-5), ($c[1]-5), $c[2]))$(Vec BoxMax @(($c[0]+5), ($c[1]+5), ($c[2]+$height)))$(Vec BoxCenter $c)$(Vec SphereCenter $c)<SphereRadius value=`"12`" />"
    $rest = '<Margin value="0.04" /><Volume value="1" /><Inertia x="1" y="1" z="1" /><MaterialIndex value="0" /><MaterialColourIndex value="0" /><ProceduralID value="0" /><RoomID value="0" /><PedDensity value="0" /><UnkFlags value="0" /><PolyFlags value="0" /><UnkType value="1" />'
    $child = "<Item type=`"GeometryBVH`">$box$rest<CompositeTransform>1 0 0 0`n0 1 0 0`n0 0 1 0`n0 0 0 1</CompositeTransform><CompositeFlags1>MAP_WEAPON, MAP_DYNAMIC, MAP_ANIMAL, MAP_COVER, MAP_VEHICLE</CompositeFlags1><CompositeFlags2>VEHICLE_NOT_BVH, VEHICLE_BVH, PED, RAGDOLL, ANIMAL, OBJECT, PROJECTILE, EXPLOSION, TEST_CAMERA, TEST_SCRIPT, TEST_VEHICLE_WHEEL</CompositeFlags2>$(Vec GeometryCenter @($c[0], $c[1], ($c[2] + $height / 2)))<UnkFloat1 value=`"0`" /><UnkFloat2 value=`"0`" /><Materials>$(& $material 1)$(& $material 55)</Materials><Vertices>`n$($verts -join "`n")`n</Vertices><Polygons>$polys</Polygons></Item>"
    $x = New-Object System.Xml.XmlDocument
    $x.LoadXml("<?xml version=`"1.0`"?><BoundsFile><Bounds type=`"Composite`">$box$rest<Children>$child</Children></Bounds></BoundsFile>")
    , [CodeWalker.GameFiles.XmlMeta]::GetYbnData($x)
}
Put 'map_a\stream\quack_floor.ybn' (Mesh 3 1)
Put 'map_b\stream\quack_floor.ybn' (Mesh 3 -1)
# in the game every collision edit has a floor of its own, so none waits for a restart to get a clean one. They hang
# 8 m up: the ground out there has never been looked at
if ($InGame) {
    $spots = @{ quack_cut = 0; quack_join = 40; quack_all = 80; quack_faces = 120; quack_bound = 160; quack_draft = 200 }
    foreach ($name in $spots.Keys) {
        Put "map_a\stream\$name.ybn" (Mesh 3 1 $spots[$name] 150 8)
        Put "map_b\stream\$name.ybn" (Mesh 3 -1 $spots[$name] 150 8)
    }
}

$bench = Entity 'prop_bench_01a' (10,10,1) 1
$lamp  = Entity 'prop_streetlight_01' (20,10,1) 2
$bin   = Entity 'prop_bin_01a' (30,10,1) 3
$shop  = Entity 'quack_shop_mlo' (100,100,10) 4 -Mlo

# map_a is complete and correct
Put 'map_a\stream\map_a.ymap' (Ymap 'map_a' ($bench + $lamp + $shop) $(if ($InGame) { Occluder (400,400,11) (30,30,20) }))
Put 'map_a\stream\a_types.ytyp' (Ytyp 'a_types' ((Archetype 'quack_shop_mlo' 6 -Mlo) + (Archetype 'quack_crate' 1)))
Put 'map_a\stream\shared_city.ymap' (Ymap 'shared_city' ((Entity 'prop_tree_01' (50,50,1) 10) + (Entity 'prop_tree_01' (55,50,1) 11)))
Put 'map_a\stream\area.ybn' (Ybn (60,60,0) (100,100,10))
if (-not $InGame) { Text 'map_a\stream\shared.ytd' 'same texture bytes' }
Text 'map_a\fxmanifest.lua' "fx_version 'cerulean'`ngame 'gta5'`nthis_is_a_map 'yes'`ndata_file 'DLC_ITYP_REQUEST' 'stream/a_types.ytyp'`n"

# map_b doubles map_a's props, puts an interior in the same room, hides it with an occluder, and forgets its manifest lines
Put 'map_b\stream\map_b.ymap' (Ymap 'map_b' ((Entity 'prop_bench_01a' (10.05,10,1) 21) + (Entity 'prop_streetlight_01' (20,10,1) 22) + (Entity 'quack_garage_mlo' (104,101,10) 23 -Mlo)))
Put 'map_b\stream\b_occl.ymap' (Ymap 'b_occl' '' ((Occluder (100,100,11) (30,30,20)) + (Occluder (300,300,11) (40,4,20) 30) + $(if ($InGame) { (Occluder (125,100,11) (30,30,20)) + (Occluder (410,400,11) (30,30,20)) })))
Put 'map_b\stream\b_types.ytyp' (Ytyp 'b_types' ((Archetype 'quack_garage_mlo' 6 -Mlo) + (Archetype 'quack_crate' 1)))
Put 'map_b\stream\shared_city.ymap' (Ymap 'shared_city' ((Entity 'prop_tree_01' (50,50,1) 10) + $bin))
Put 'map_b\stream\area_b.ybn' (Ybn (61,61,0) (99,99,10))
Text 'map_b\fxmanifest.lua' "fx_version 'cerulean'`ngame 'gta5'`n"

# textures: an identical copy
if (-not $InGame) { Text 'map_c\stream\shared.ytd' 'same texture bytes' }
Text 'map_c\fxmanifest.lua' "fx_version 'cerulean'`ngame 'gta5'`n"

# LOD lights: a lodlights file and the distant file that places its lights, edited differently by two maps.
# Each light carries its number in hash, falloff, colour and position, so a shifted entry shows
function Lights($map, [int[]]$ids, [int]$street) {
    $pos = -join ($ids | ForEach-Object { $p = At @((($_ % 50) * 2), (40 + [math]::Floor($_ / 50) * 2), 5); "<Item><x value=`"$($p[0])`" /><y value=`"$($p[1])`" /><z value=`"$($p[2])`" /></Item>" })
    $dir = -join ($ids | ForEach-Object { '<Item><x value="0" /><y value="0" /><z value="-1" /></Item>' })
    $col = $ids | ForEach-Object { 4278190080 + $_ }
    $num = @($ids | ForEach-Object { 1 }) -join ' '
    $head = { param($name, $parent, $content) "<?xml version=`"1.0`"?><CMapData><name>$name</name><parent>$parent</parent><flags value=`"0`" /><contentFlags value=`"$content`" />$(Vec streamingExtentsMin (At (-500,-500,-500)))$(Vec streamingExtentsMax (At (500,500,500)))$(Vec entitiesExtentsMin (At (0,0,0)))$(Vec entitiesExtentsMax (At (200,200,30)))<entities /><containerLods /><boxOccluders /><occludeModels /><physicsDictionaries /><instancedData><ImapLink /><PropInstanceList /><GrassInstanceList /></instancedData><timeCycleModifiers /><carGenerators />" }
    $tail = '<block><version value="0" /><flags value="0" /><name>x</name><exportedBy>x</exportedBy><owner>x</owner><time>x</time></block></CMapData>'
    $lod = (& $head 'quack_lodlights' 'quack_distlodlights' 128) + "<LODLightsSOA><direction itemType=`"FloatXYZ`">$dir</direction><falloff>$($ids -join ' ')</falloff><falloffExponent>$num</falloffExponent><timeAndStateFlags>$num</timeAndStateFlags><hash>$($ids -join ' ')</hash><coneInnerAngle>$num</coneInnerAngle><coneOuterAngleOrCapExt>$num</coneOuterAngleOrCapExt><coronaIntensity>$num</coronaIntensity></LODLightsSOA><DistantLODLightsSOA><position /><RGBI /><numStreetLights value=`"0`" /><category value=`"0`" /></DistantLODLightsSOA>" + $tail
    $far = (& $head 'quack_distlodlights' '' 256) + "<LODLightsSOA><direction /><falloff /><falloffExponent /><timeAndStateFlags /><hash /><coneInnerAngle /><coneOuterAngleOrCapExt /><coronaIntensity /></LODLightsSOA><DistantLODLightsSOA><position itemType=`"FloatXYZ`">$pos</position><RGBI>$($col -join ' ')</RGBI><numStreetLights value=`"$street`" /><category value=`"1`" /></DistantLODLightsSOA>" + $tail
    $dir = if ($InGame) { "$map\stream" } else { "lights\$map\stream" }
    Put "$dir\quack_lodlights.ymap" (Build $lod)
    Put "$dir\quack_distlodlights.ymap" (Build $far)
}
# map_b loads last and wins; the first two or three of each list are street lights
Lights 'map_a' (@(1, 2, 101) + @(3, 4, 5, 6, 102) + @(1000..2999)) 3
Lights 'map_b' (@(1, 2) + @(3, 4, 5, 6, 7, 8)) 2

# two different models under one name, each placed by its own map: only one loads until one is renamed
if ($InGame) {
    $props = Join-Path $Out '..\gameprops'
    # an older folder (or one with another occluder mesh) is filled again
    if (-not (Test-Path (Join-Path $props 'quack_layout_b.ydr')) -or -not (Test-Path (Join-Path $props 'occluder_quad.ymap'))) {
        & (Join-Path $PSScriptRoot 'game-props.ps1') -CodeWalker $CodeWalker -Out $props
    }
    foreach ($m in @(@('map_a', 'a', 'prop_barrel_01a', 10), @('map_b', 'b', 'prop_roadcone02a', 16))) {
        $map, $side, $model, $x = $m
        Put "$map\stream\quack_prop.ydr" ([IO.File]::ReadAllBytes((Join-Path $props "$model.ydr")))
        Put "$map\stream\quack_prop_$side.ytyp" (Ytyp "quack_prop_$side" (Archetype 'quack_prop' 2 -Prop))
        Put "$map\stream\quack_prop_$side.ymap" (Ymap "quack_prop_$side" (Entity 'quack_prop' ($x, 32, 2) (4000 + $x)))
        Add-Content (Join-Path $Out "$map\fxmanifest.lua") "data_file 'DLC_ITYP_REQUEST' 'stream/quack_prop_$side.ytyp'"
    }
    # two different models under one name that only map_b places: merged, one prop shows both
    Put 'map_a\stream\quack_pair.ydr' ([IO.File]::ReadAllBytes((Join-Path $props 'prop_barrel_01a.ydr')))
    Put 'map_b\stream\quack_pair.ydr' ([IO.File]::ReadAllBytes((Join-Path $props 'prop_roadcone02a.ydr')))
    Put 'map_b\stream\quack_pair.ytyp' (Ytyp 'quack_pair' (Archetype 'quack_pair' 2 -Prop))
    Put 'map_b\stream\quack_pair.ymap' (Ymap 'quack_pair' (Entity 'quack_pair' (22,32,2) 4022))
    Add-Content (Join-Path $Out 'map_b\fxmanifest.lua') "data_file 'DLC_ITYP_REQUEST' 'stream/quack_pair.ytyp'"
    # one object both ytyps define the same way, only map_b places it, and its model is map_a's: with map_b's
    # definition removed it has to keep spawning. map_b's other definition has to survive the rewrite
    Put 'map_a\stream\quack_twin.ydr' ([IO.File]::ReadAllBytes((Join-Path $props 'prop_barrel_01a.ydr')))
    Put 'map_b\stream\quack_only.ydr' ([IO.File]::ReadAllBytes((Join-Path $props 'prop_roadcone02a.ydr')))
    Put 'map_a\stream\quack_twin_a.ytyp' (Ytyp 'quack_twin_a' (Archetype 'quack_twin' 2 -Prop))
    Put 'map_b\stream\quack_twin_b.ytyp' (Ytyp 'quack_twin_b' ((Archetype 'quack_twin' 2 -Prop) + (Archetype 'quack_only' 2 -Prop)))
    Put 'map_b\stream\quack_twin.ymap' (Ymap 'quack_twin' ((Entity 'quack_twin' (28,32,2) 4028) + (Entity 'quack_only' (34,32,2) 4034)))
    Add-Content (Join-Path $Out 'map_a\fxmanifest.lua') "data_file 'DLC_ITYP_REQUEST' 'stream/quack_twin_a.ytyp'"
    Add-Content (Join-Path $Out 'map_b\fxmanifest.lua') "data_file 'DLC_ITYP_REQUEST' 'stream/quack_twin_b.ytyp'"
    # two different fragments under one name, each placed by its own map: only one loads until one is renamed
    foreach ($f in @(@('map_a', 'a', 'prop_postbox_01a', 54), @('map_b', 'b', 'prop_bin_05a', 58))) {
        $map, $side, $model, $x = $f
        Put "$map\stream\quack_frag.yft" ([IO.File]::ReadAllBytes((Join-Path $props "$model.yft")))
        Put "$map\stream\quack_frag_$side.ytyp" (Ytyp "quack_frag_$side" (Archetype 'quack_frag' 2 -Fragment))
        Put "$map\stream\quack_frag_$side.ymap" (Ymap "quack_frag_$side" (Entity 'quack_frag' ($x, 32, 2) (4000 + $x)))
        Add-Content (Join-Path $Out "$map\fxmanifest.lua") "data_file 'DLC_ITYP_REQUEST' 'stream/quack_frag_$side.ytyp'"
    }
    # one fragment twice under one name, the second copy drawn 2.5 m further east: merged, one prop draws both and keeps
    # the loading copy's physics. Only map_b, which loads last, places it
    & node (Join-Path $PSScriptRoot 'shift-yft.js') (Join-Path $props 'prop_postbox_01a.yft') (Join-Path $props 'quack_shifted.yft') 2.5
    if ($LASTEXITCODE) { throw 'shift-yft.js failed' }
    Put 'map_a\stream\quack_break.yft' ([IO.File]::ReadAllBytes((Join-Path $props 'quack_shifted.yft')))
    Put 'map_b\stream\quack_break.yft' ([IO.File]::ReadAllBytes((Join-Path $props 'prop_postbox_01a.yft')))
    Put 'map_b\stream\quack_break.ytyp' (Ytyp 'quack_break' (Archetype 'quack_break' 4 -Fragment))
    Put 'map_b\stream\quack_break.ymap' (Ymap 'quack_break' (Entity 'quack_break' (66,32,2) 4066))
    Add-Content (Join-Path $Out 'map_b\fxmanifest.lua') "data_file 'DLC_ITYP_REQUEST' 'stream/quack_break.ytyp'"
    # two props with different skeletons under one name: the shifted post box's parts go onto the bin's skeleton
    Put 'map_a\stream\quack_skel.yft' ([IO.File]::ReadAllBytes((Join-Path $props 'quack_shifted.yft')))
    Put 'map_b\stream\quack_skel.yft' ([IO.File]::ReadAllBytes((Join-Path $props 'prop_bin_05a.yft')))
    Put 'map_b\stream\quack_skel.ytyp' (Ytyp 'quack_skel' (Archetype 'quack_skel' 4 -Fragment))
    Put 'map_b\stream\quack_skel.ymap' (Ymap 'quack_skel' (Entity 'quack_skel' (74,32,2) 4074))
    Add-Content (Join-Path $Out 'map_b\fxmanifest.lua') "data_file 'DLC_ITYP_REQUEST' 'stream/quack_skel.ytyp'"
    # one shader with two vertex layouts: a barrel, and in the loading copy a barrel 1.5 m east with a second set of
    # texture coordinates. And a lamp with a light, merged into a post box that has none. Only map_b places them
    foreach ($m in @(@('quack_layout', 'ydr', 'prop_barrel_01a', 'quack_layout_b', 80), @('quack_lamp', 'yft', 'prop_walllight_ld_01', 'prop_postbox_01a', 86))) {
        $name, $ext, $loser, $loads, $x = $m
        Put "map_a\stream\$name.$ext" ([IO.File]::ReadAllBytes((Join-Path $props "$loser.$ext")))
        Put "map_b\stream\$name.$ext" ([IO.File]::ReadAllBytes((Join-Path $props "$loads.$ext")))
        $type = if ($ext -eq 'yft') { Archetype $name 4 -Fragment } else { Archetype $name 3 -Prop }
        Put "map_b\stream\$name.ytyp" (Ytyp $name $type)
        Put "map_b\stream\$name.ymap" (Ymap $name (Entity $name ($x,32,2) (4000 + $x)))
        Add-Content (Join-Path $Out 'map_b\fxmanifest.lua') "data_file 'DLC_ITYP_REQUEST' 'stream/$name.ytyp'"
    }
    # two dictionaries under one name, each map placing its own drawable: only one draws until they are merged
    foreach ($m in @(@('map_a', 'a', 'quack_d1', 40), @('map_b', 'b', 'quack_d2', 46))) {
        $map, $side, $drawable, $x = $m
        Put "$map\stream\quack_pack.ydd" ([IO.File]::ReadAllBytes((Join-Path $props "quack_pack_$side.ydd")))
        Put "$map\stream\quack_pack_$side.ytyp" (Ytyp "quack_pack_$side" (Archetype $drawable 2 -Dict 'quack_pack'))
        Put "$map\stream\quack_pack_$side.ymap" (Ymap "quack_pack_$side" (Entity $drawable ($x, 32, 2) (4000 + $x)))
        Add-Content (Join-Path $Out "$map\fxmanifest.lua") "data_file 'DLC_ITYP_REQUEST' 'stream/quack_pack_$side.ytyp'"
    }
}

# an occluder from map_a between the camera and three postboxes, around the spot where map_b places an interior. The
# game knows no such interior and places nothing; the scan only needs the entry. Switched off, the postboxes show. The
# postboxes share the interior's ymap: alone in it, the scan would take the file's extents for the interior
if ($InGame) {
    Put 'map_a\stream\quack_cover.ymap' (Ymap 'quack_cover' '' (Occluder (-90,40,9) (30,4,20)))
    $posts = -join (@(-93, -90, -87) | ForEach-Object { Entity 'prop_postbox_01a' ($_, 55, 1) (6200 + $_) })
    $script:InGame = $false  # the one interior entry the game is given
    $inside = Entity 'quack_none_mlo' (-90, 40, 9) 6001 -Mlo
    $script:InGame = $true
    Put 'map_b\stream\quack_interior.ymap' (Ymap 'quack_interior' ($posts + $inside))
}

# texture dictionaries of one name with one texture each, red against blue: nothing in the world uses them, the menu
# shows both pictures
function Dds([int]$colour) {
    $head = [byte[]]::new(128)
    [Text.Encoding]::ASCII.GetBytes('DDS ').CopyTo($head, 0)
    foreach ($f in @(@(4, 124), @(8, 0x81007), @(12, 64), @(16, 64), @(20, 2048), @(28, 1), @(76, 32), @(80, 4), @(108, 0x1000))) { [BitConverter]::GetBytes([int]$f[1]).CopyTo($head, $f[0]) }
    [Text.Encoding]::ASCII.GetBytes('DXT1').CopyTo($head, 84)
    $block = [byte[]]@(($colour -band 255), ($colour -shr 8), ($colour -band 255), ($colour -shr 8), 0, 0, 0, 0)
    , [byte[]]($head + @(1..256 | ForEach-Object { $block }))
}
if ($InGame) {
    $dds = Join-Path $Out '..\ytd-source'
    New-Item -ItemType Directory -Force $dds | Out-Null
    foreach ($m in @(@('map_a', 0xF800), @('map_b', 0x001F))) {
        [IO.File]::WriteAllBytes((Join-Path $dds 'quack_wall.dds'), (Dds $m[1]))
        $doc = New-Object Xml.XmlDocument
        $doc.LoadXml('<TextureDictionary><Item><Name>quack_wall</Name><Unk32 value="0" /><Usage>DIFFUSE</Usage><UsageFlags /><ExtraFlags value="0" /><Width value="64" /><Height value="64" /><MipLevels value="1" /><Format>D3DFMT_DXT1</Format><FileName>quack_wall.dds</FileName></Item></TextureDictionary>')
        Put "$($m[0])\stream\quack_tex.ytd" ([CodeWalker.GameFiles.XmlYtd]::GetYtd($doc, $dds).Save())
    }
}

# an interior entry the game knows nothing about, as for quack_cover above
function Room($pos, $guid, $arch = 'quack_none_mlo') {
    $script:InGame = $false
    $entry = Entity $arch $pos $guid -Mlo
    $script:InGame = $true
    $entry
}
# the same as quack_cover with an occluder mesh in place of the box: a wall of four corners, drawn from both sides
if ($InGame) {
    $source = Join-Path $Out '..\gameprops\occluder_quad.ymap'
    $wall = Join-Path $Out 'map_a\stream\quack_meshcover.ymap'
    $c = At (-150, 40, -1)
    & node (Join-Path $PSScriptRoot 'move-occluder.js') $source $wall $c[0] $c[1] $c[2]
    if ($LASTEXITCODE) { throw 'move-occluder.js failed' }
    $posts = -join (@(-153, -150, -147) | ForEach-Object { Entity 'prop_postbox_01a' ($_, 55, 1) (6400 + $_) })
    Put 'map_b\stream\quack_meshinterior.ymap' (Ymap 'quack_meshinterior' ($posts + (Room (-150, 40, 9) 6002)))
    # two interiors of different maps in one space, for moving one of them
    foreach ($m in @(@('map_a', 'a', -200, 6003), @('map_b', 'b', -198, 6004))) {
        $map, $side, $x, $guid = $m
        Put "$map\stream\quack_move_$side.ymap" (Ymap "quack_move_$side" ((Entity 'prop_bench_01a' ($x, 50, 1) ($guid + 500)) + (Room ($x, 40, 9) $guid)))
    }
}

# a real interior for moving in game, with an entry the game knows nothing about on top of it. It is a free map
# (PolyForm Noncommercial), downloaded and never committed; a copy of a game room does not load. e2e.py holds its
# position and floor points, so the commit is fixed.
if ($InGame) {
    $room = Join-Path $Out '..\interior'
    if (-not (Test-Path (Join-Path $room 'stream'))) {
        git clone -q https://github.com/MalibuTechTeam/iak_drug_farm.git $room
        git -C $room checkout -q e1ec2e2823cbf823f94d5a54ca74cfa830cc3bb9
        if ($LASTEXITCODE) { throw 'the interior map could not be downloaded' }
    }
    # only the streamed files: none of its scripts or manifest
    Get-ChildItem (Join-Path $room 'stream') -File | ForEach-Object { Put "map_a\stream\$($_.Name)" ([IO.File]::ReadAllBytes($_.FullName)) }
    # its place in the world (-34.538, 2879.564, 62.092) as an offset from the site, 2 m east
    Put 'map_b\stream\quack_real_b.ymap' (Ymap 'quack_real_b' ((Entity 'prop_bench_01a' (-258, 80, 1) 6502) + (Room (1303.462, 5923.564, 49.092) 6006)))
}

# a bench left three metres in the air, for the editor's height check
if ($InGame) { Put 'map_a\stream\quack_floating.ymap' (Ymap 'quack_floating' (Entity 'prop_bench_01a' (-40,0,4) 5001)) }

# read every file back with CodeWalker, so a fixture it cannot open fails here
Get-ChildItem $out -Recurse -Include *.ymap, *.ytyp | ForEach-Object {
    $f = if ($_.Extension -eq '.ymap') { New-Object CodeWalker.GameFiles.YmapFile } else { New-Object CodeWalker.GameFiles.YtypFile }
    $f.Load([IO.File]::ReadAllBytes($_.FullName))
}
# two large versions of one ymap, 250 cones each at different spots: merged, the file spans many memory pages
if ($InGame) {
    foreach ($m in @(@('map_a', 0, 1000), @('map_b', 20, 2000))) {
        $cones = -join (0..249 | ForEach-Object { Entity 'prop_roadcone02a' (((100 + $m[1] + ($_ % 10) * 1.5)), (20 + [math]::Floor($_ / 10) * 1.5), 1) ($m[2] + $_) })
        Put "$($m[0])\stream\quack_big.ymap" (Ymap 'quack_big' $cones)
    }
}

"fixtures written to $out"
