<div align="center">

<img src="docs/duck.svg" width="128" alt="The Quack duck">

# Quack-ConflictTool

[<img src="https://img.shields.io/badge/Download-latest%20release-2563C9?style=for-the-badge" height="36" alt="Download Quack-ConflictTool">](https://github.com/alexspbraz/Quack-ConflictTool/releases/latest)

[<img src="https://storage.ko-fi.com/cdn/kofi2.png?v=3" height="36" alt="Support me on Ko-fi">](https://ko-fi.com/alexquack)

**Finds map conflicts between your FiveM resources and fixes the ones that can be fixed safely.**

</div>

It reads the streamed files of every started resource, lists what clashes, and takes you to the spot. No framework needed.

<img src="docs/ingame-menu.jpg" width="100%" alt="In game: the conflict list, markers, and the collision that differs between two maps drawn in red">

## What it does

### What it finds

Words used below: a ymap says where props are placed, a ytyp defines objects, a ybn is collision, a ytd holds
textures, an MLO is an interior, LOD is the simpler model drawn from far away, and an occluder is an invisible
shape that stops the game drawing what is behind it.

| Kind | What it means |
|---|---|
| Same file twice | Two resources stream a `.ymap`, `.ybn`, `.ytd`, model and so on with the same name. Only one loads. For ymaps you also see how many props the other copy loses, and LOD links that no longer fit the parent map. |
| Doubled props | The same model at the same spot from two resources. Usually one map installed twice. |
| Overlapping interiors | Two MLOs from different resources in the same space. |
| Overlapping collision | `.ybn` files from two resources covering the same area. Often fine, but worth a look if you run into invisible walls. |
| Occluder over interior | A box occluder from one resource covers another resource's interior, so parts of it can vanish. |
| Object defined twice | The same archetype in two `.ytyp` files. |
| Manifest | Map files without `this_is_a_map`, prop packs whose ytyp is not registered with `DLC_ITYP_REQUEST`, missing ytyp files, two `replace_level_meta`. |
| Audio occlusion | The same `stream/<number>.ymt` in two resources, so one interior gets the wrong sound occlusion. |
| Occluder mesh | An occluder mesh from one resource reaches around another's interior. A hint; with `disableOccluders` it can be switched off. |
| Same timecycle name | Two resources define a timecycle modifier with one name and different settings. |
| Props outside map limits | Props outside a ymap's entity extents, so they can pop in late. |
| Stale streaming limits | A prop's LOD distance reaches past the ymap's streaming extents, so it can pop in or never load. |
| Broken values | Coordinates that are not numbers or far outside the world, broken rotation, zero scale. |
| Prop placed twice | The same model twice on one spot inside a ymap. |
| Collision out of place | A world collision file over 200 m from every ymap of its resource. |
| Interior without collision | A resource defines interiors but has no interior collision. |
| Texture problem | In a `.ytd` of a map resource: textures of 4096 px or more, large ones with no mipmaps or no compression, over 16 MB in one dictionary, the same texture stored twice. |
| Base-game overrides | Not a finding of its own: files that replace one of the game's are tagged and listed under **Scan details**. Needs the list described in [READMORE.md](READMORE.md#labelling-base-game-overrides). |
| Overlapping occluders | Two maps each bring an occluder for the same spot. |
| Oversized file | A streamed file that takes more than 16 MB of memory once loaded. |

### What it can fix

- **Take out spare copies** of files that are byte for byte the same. The copy that stays is in one resource
  only, so keep that resource running: the other map now needs it.
- **Apply safe fixes** does that for every finding in the list as you have it filtered, and hides doubled props.
  Ignored findings are skipped. Click it twice to confirm. One Ctrl+Z takes it all back.
- **Keep one** of two different files with the same name, or take one out. A file taken out is moved to the
  backups, not deleted.
- **Hide doubled props** in game. No file is touched, and the Undo tab shows them again. A prop is hidden only
  near a player (about 200 to 250 m), so from further away it still shows doubled.
- **Add the missing manifest lines.**
- Every finding says **what to do**, also when the menu has no button for it.

Every file change copies the original into `data/backups` first, checks the copy, and can be undone from the
Undo tab. **File changes apply after a server restart.** Do not restart a map resource on a running server to apply
them: that registers its files again and can make the wrong copy load. Nothing is changed unless you press a
button, and escrowed resources are never changed.

With the default settings it can move map files to the backups and add lines to a manifest, but it never rewrites
a map file. The fixes that do are [experimental](READMORE.md#experimental-fixes) and off.

### Other features

<p>
  <img src="docs/ingame-editor.jpg" alt="The world editor on a doubled bench, with its right click menu" height="260" align="top">
  <img src="docs/menu-list.png" alt="The conflict list with two entries open" height="260" align="top">
</p>

- **Highlight**: open a finding to see it drawn in the world, up to 150 m away (`Config.MarkerDistance`).
- **Markers**: tick **Markers** to show them in the world. Right click one, with no weapon in hand, to go there,
  edit it or ignore it.
- **World and collision editors** to move props, occluders and collision. They are
  [experimental](READMORE.md#world-editor) and off until you turn on `editProps`.
- **Filter** by severity, kind, resource and file type, and search by file, resource or model name.
- **Reports** as JSON, Markdown, CSV and text, or copied to the clipboard.
- **Undo** your last decisions with Ctrl+Z, set your own key for the menu, and see which resources take the most
  memory.

## Requirements

A FiveM server (FXServer). No framework, database or other resource. At start it checks GitHub for a newer
version; set `Config.UpdateUrl = ''` to turn that off.

## Install

1. Download the zip from the [latest release](https://github.com/alexspbraz/Quack-ConflictTool/releases/latest),
   unpack it and copy the `Quack-ConflictTool` folder into your `resources`.
2. In `server.cfg`:

   ```
   ensure Quack-ConflictTool
   add_ace group.admin quackconflict allow
   ```

   This gives access to everyone in `group.admin`. If you are not in it, add
   `add_principal identifier.license:YOUR_LICENSE group.admin`. On a private test server you can skip the
   permission with `Config.RequireAce = false` in `config.lua`. Every player can then use the tool, including the
   buttons that disable or rewrite map files.

3. In game, type `/conflicttool` and press **Scan**.

`conflictscan` in the server console runs a scan and prints the report.

**Write permission.** Newer server builds stop a resource from writing into another one. If a fix is refused, the
menu shows the lines to add to `server.cfg`, one per map. They are also in `data/fs-permissions.cfg`, which keeps
only the last refusal. Each line lets the tool write anywhere in that resource:

```
add_filesystem_permission Quack-ConflictTool write map_name
```

Restart the server, then press the fix again.

**Updating.** Copy the new files over the old folder and keep your `config.lua`. Do not delete the old folder:
`data/` holds your backups, and without it nothing can be undone.

## Read more

**[READMORE.md](READMORE.md)** covers the experimental and Blender fixes, the world and collision editors, settings, limits, base-game overrides and development.

## Licence

[GPL-3.0](LICENSE).
