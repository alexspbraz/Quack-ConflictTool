# Quack-ConflictTool: read more

[Back to the README](README.md)

[Fixing in depth](#fixing-in-depth) · [World editor](#world-editor) · [Collision editor](#collision-editor) · [Settings](#settings) · [Limits](#limits) · [Labelling base-game overrides](#labelling-base-game-overrides) · [Development](#development)

## Fixing in depth

### Experimental fixes

These rewrite map files. Each is off until you turn it on in `Config.Experimental`, backs up what it touches and
can be undone. They are tested against CodeWalker and on a local test server, not on a busy one, so try them on a
test server first.

| Option | What it does | Refuses when |
|---|---|---|
| `buryProps` | Moves doubled props in the second file down past their draw distance (`Config.BuryDepth`). They are not deleted, so LOD indices stay right. | a prop moved since the scan, or every doubled prop is the far version of other props |
| `disableOccluders` | Shrinks the occluder boxes over another map's interior to zero size. An occluder mesh there can be switched off too. | the file changed since the scan |
| `mergeYmaps` | Adds to the copy that loads the props that only the losing copies have, and moves the losing copies out. | the copies have different LOD parents, the props are part of a LOD chain, or a copy also has its own occluders, car generators, lights or grass. A prop the loading copy has moved is not added back. |
| `mergeYmaps`, LOD lights | Adds the distant lights that only the losing copies have. Both files of the pair, lodlights and distlodlights, change together. | a resource does not hold both files, or the light lists do not line up. A light one map removed comes back. |
| `editProps` | Turns on the world editor, the Maps tab and the Collision tab (see below). | a prop is part of a LOD chain, or the game placed it |
| `renameModels` | Two different `.ydr` or `.yft` under one name: the losing one gets a new name, together with its own textures and collision of that name, and its resource's ytyp and ymap files are updated to match. | its resource does not define the object in a ytyp of its own, or one of its map files cannot be read. Scripts that spawn the old name get the model that loads now. |
| `mergeCollision` | Two different `.ybn` under one name: one file with both creators' collision. **Loading copy exact** keeps the copy that loads as it is and adds what only the others have. **Keep all** keeps every bound of each. With the editor on, either can be made as a **draft** first: nothing is written until you write it. A wall one creator cut away can come back, so check the place in game. | a file is a single bound, or holds something the tool does not know how to move |
| `mergeModels` | Two different `.ydd`, `.ydr` or `.yft` under one name: one file holding both models. The skeleton of the copy that loads is kept, so the other copy's parts do not move on their own. In a `.yft` only the drawn models and lights are added (no lights if the other copy has several bones; the merge says so): what breaks, moves and collides stays that of the copy that loads. | the skeletons differ and the model is skinned (bent by its bones) |
| `moveInteriors` | On two interiors from different maps in one space: type how far to move one and how much to turn it, preview its box and collision, then write it. The interior's contents go with it; props, occluders and scripts around it do not, and audio occlusion files made for the old place are warned about. If the map file holds anything besides that interior, the game can still report it at the old place. Needs `editProps` for the controls. | the map file holds something the tool does not know |
| `dedupeArchetypes` | Removes from the second ytyp the definitions that are identical in the first one. Interiors and definitions that differ stay. The second map then needs the first resource to be running. | nothing is identical |

Expect a refusal on many edited vanilla ymaps: their props often hang in a LOD chain, which only a map
editor can rebuild safely.

### Merging collision with Blender

When two resources have a `.ybn` of the same name, only one loads. This script merges them. It runs on your PC, not in the
game, and needs [Blender](https://www.blender.org) 5.2 with [Sollumz](https://sollumz.org) 2.9 (installed from Sollumz's own
extension repository) and Node. If Blender is not in its default Windows folder, set `BLENDER` to the path of
`blender.exe`.

It is in the repository's `tools` folder, not in the release zip.

```
node tools/merge-collision.js <resources folder> <winner resource> <loser resource> <file.ybn> [original.ybn]
```

The resources folder has to contain `Quack-ConflictTool` as well. The winner gets the merged file and the loser's
copy is moved out. Restart the server afterwards. Both files are backed up, so the Undo tab in the menu restores
them.

- Without `original.ybn` (the file from the game, saved with CodeWalker's export) the merge is a plain union:
  a hole one map cut in the ground is filled again by the other map's copy. With it, cuts stay cut.
- Sollumz writes every surface's colour index (the colour of dust and tyre marks) as 0. Surface type, room and flags stay.
- Triangles with no size are dropped. If more than 0.3% of a file (rounded up) cannot be read, nothing is written.
- Interior (local space) and world collision are never merged together.

Tested on 53 real collision files, not on a running server.

### Preparing a fix for Blender

Some fixes have to be made by hand, such as reshaping a model or collision, or changing an interior beyond moving it. On such findings (same collision or model file
twice, overlapping interiors or collision, occluder over an interior) **Prepare for Blender** puts copies of every
file involved into `exports/blender-…` in the resource folder, with `STEPS.md` (what is wrong and where to put each
file back) and `open.cmd` / `open.py`, which open them with Sollumz, one collection per resource. `STEPS.md` also says how to do
it with CodeWalker. Originals are only
read. For a collision file two resources have, `fix.cmd` also merges the copies in Blender into `fixed/`. Escrowed files are listed, not copied. The folder can be copied to another PC.

## Highlights and markers

For doubled props, green stays and red is extra. Two overlapping maps each get a box; occluders and broken props
get one around them. Two different copies of a ymap or ybn show the props or faces that differ, with collision in
red. Two models under one name show the faces that differ, and two texture files show the differing textures as
pictures in the menu. At most 100 boxes are drawn at once.

Markers are amber for occluders and red for collision. Others are purple, pink or blue for high, medium or low
severity. Look at one to read the model names. CSV, text and copied reports use the columns ticked under
**Columns**, or the default in `config.lua`.

## World editor

<img src="docs/ingame-editor.jpg" width="100%" alt="Moving a doubled bench, with the right click menu open">

Needs `editProps`. Press **Edit in the world** in the menu, or **Edit in the world** on a conflict with doubled props,
broken props or box occluders. Aim at a prop, then move it, turn it or remove it. Removing buries it far below the
map in its file (`Config.BuryDepth`). A see-through copy shows where a moved prop will land. A prop can move 100 m
at most, and collision is not moved with it.

Occluder boxes can be picked too: move, turn and resize them, push or pull one side, shrink one until it is clear
of the others, merge a group into one, or switch it off.

The **Maps** tab lists every map file and searches its props by model. After moving one prop you can move the whole
map by the same offset.

| Key | |
|---|---|
| E | pick at the crosshair, or under the pointer in mouse mode |
| Y | undo: the unsaved change, else the editor's last saved one |
| Q | next prop in the list |
| Arrows, PageUp/PageDown | move, as the camera sees it; hold Shift for 1 m |
| Z / X | turn |
| Enter | save |
| Delete | remove |
| B | snap to ground |
| U | type values |
| H | grid snap, 0.25 m and 15 degrees |
| G | list the props within 60 m that float above the ground or are sunk into it |
| F | free camera, up to 250 m from you (WASD, Space, Ctrl, Shift) |
| M | mouse mode: click a prop, drag its handles, right click for the menu, hold the right button to look around |
| 1 / 2 / 3 | move handles, rotate handles, handles along the prop or the world |
| 4 | size handles (occluder boxes) |
| K | ignore the conflict |
| J | next conflict with something to edit |
| I | the short key strip, every key, or no text |
| Backspace | close |

K and J work when you opened the editor from a conflict. Every key can be changed under
Settings > Key Bindings > FiveM.

The editor starts in mouse mode, however you open it (M remembers your choice). Opened from the menu, it returns to
the menu when closed. The strip at the bottom shows what can be pressed right now, the main action first. After a
save it says which resources wait for a server restart.

## Collision editor

<p>
  <img src="docs/ingame-collision.jpg" alt="Moving a collision bound with drag arrows" height="260" align="top">
  <img src="docs/ingame-paint.jpg" alt="Painting a surface and its flags" height="260" align="top">
</p>

The **Collision** tab needs `editProps`. It lists every streamed `.ybn`, with how many copies share its name.
**Check in game** casts rays to show which copy the game loaded. **Show** draws the faces in the world, coloured by
surface, and V draws them through walls. A `.ybn` in a conflict also has an **Edit collision** button.

- Hold the left button over faces to choose them, hold Ctrl as well to unchoose, and size the brush with numpad + and - (the wheel works too, except while the mouse pointer is out). E
  chooses every face of the surface you aim at.
- M gives you the mouse. Right click to paint a surface and its flags, remove the chosen faces, or move and turn
  the chosen faces, one bound or the whole file.

Every file is backed up before it changes. Painting and removing are written at once, a move when you press Enter.
**Restart the server to see it.** Restarting only the map resource keeps the old collision and can crash a running
game.

## Settings

All in `config.lua`. The **Settings** tab lets each player pick their own menu side, language and marker distance.

| Option | Default | |
|---|---|---|
| `Config.Locale` | `'en'` | `'pt-pt'` included |
| `Config.Command` | `'conflicttool'` | chat command that opens the menu |
| `Config.Key` | `''` | key that opens the menu; empty: each admin can set one |
| `Config.RequireAce` | `true` | only players with the `quackconflict` permission can use the tool |
| `Config.Side` | `'right'` | side of the screen |
| `Config.UpdateUrl` | the script's `fxmanifest.lua` on GitHub | a newer version there is said in the server console; `''`: no check |
| `Config.UiAccent`, `Config.UiAccentText` | `'#ff7ac8'`, `'#2b0a1c'` | accent colour of the menu and the text on it. Each player can pick another in the menu |
| `Config.DoubleDistance` | `0.5` | metres between two props that count as doubled |
| `Config.MloDistance` | `15.0` | size assumed for an interior without bounds |
| `Config.MaxPerKind` | `200` | most conflicts listed per kind |
| `Config.IgnoreResources` | `{}` | never scanned |
| `Config.Experimental` | all `false` | the fixes above |
| `Config.BuryDepth` | `0` | metres a buried prop goes down; 0: 100 m past its own draw distance |
| `Config.ExportColumns` | all | columns of the CSV, text and copied reports |
| `Config.MarkerDistance` | `150.0` | how far markers and boxes are drawn |

## Limits

- Only your resources are compared with each other. Conflicts with the base game's own map are not detected.
- Which copy of a file loads is worked out from resource names, so the menu says "likely loads".
- Escrowed (`.fxap`) files cannot be read. They are listed under Scan details.
- Interior overlap uses the bounds in the ytyp. Without them it uses the extents of a ymap that places only that
  interior, and failing that `MloDistance`.

## Labelling base-game overrides

The script is not in the release zip. Download the repository (**Code > Download ZIP**) and run it from its top
folder. The server has no copy of the game, so make the list once on a PC that has GTA V and
[CodeWalker](https://github.com/dexyfex/CodeWalker):

```powershell
powershell -ExecutionPolicy Bypass -File tools\index-game.ps1 -Game "C:\...\Grand Theft Auto V" -CodeWalker "C:\...\CodeWalker"
```

It writes `data/basegame.txt` (file names) and `data/materials.txt` (collision surface names) in the resource
folder. Copy them to the server's copy of the resource.

## Development

The server side is JavaScript, the in-game side Lua and a plain HTML menu, with no packages and no build step.
Developing it needs Node, and for some tests Windows, CodeWalker, Python or Blender.

```
cd dev
npm install
npm test
python hide_test.py      # the client's hide script, needs: pip install lupa
python highlight_test.py # the boxes drawn in the world
node scan-folder.js <resources folder>     # scan without a server
node natives.js [folder with natives*.json]  # default: ../../Quack-CCTVEditor/dev/natives
node preview.js                            # screenshots into dev/preview/
```

The test maps in `dev/fixtures` are written by CodeWalker (`npm run fixtures`), so the parsers are tested against
files this project did not produce.

### In-game test

`dev/ingame/e2e.py` starts a local server with maps that conflict on purpose, joins with the FiveM client, clicks
through the real menu and checks the files and the world. `dev/ingame/setup.ps1` builds the server it uses, once,
and you add a registration key to `_testserver/data/license.cfg`. The game window comes to the front, so leave the
PC alone while it runs.

```powershell
..\_testserver\venv\Scripts\python -I dev\ingame\e2e.py
```
