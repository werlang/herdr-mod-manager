# herdr-mod-manager

Source of truth for the `mod-manager` mod: a **Mods** screen (settings-style) that lists installed mods with an enable/disable toggle, browses mods from herdr.dev (**Browse** tab), and updates mods installed from there.

- `mods/mod-manager/main.js` — the dialog (opens with `mod.open mod-manager`, suggested shortcut `cmd-shift-,`).
- `mods/mod-manager/manager.js` — pure logic (no `herdr` imports): mod references in layouts, fallback, disable, and restore. Tested with `node --test test/`.
- `mods/mod-manager/placement.js` — pure logic: where a new mod goes in a layout (`spotFromRecipe`, `placeInLayout`). Tested with `node --test test/`.
- `mods/mod-manager/catalog.js` — pure logic for the `https://assets.herdr.dev/mods/index.json` index: listing validation, pending updates, free name, renaming paths/keys, merging `keys.json`, risk notes. Tested with `node --test test/`.

## How disabling works

1. In personal layouts (`layouts/*.json`, never the shipped ones in `installed.json`) that use the mod: the block falls back to `cloned_from` from `mod.json`, otherwise to the shipped mod matching the block id, otherwise becomes `hidden`; stack header reverts to `tabs`; pane header is removed; `terminal_menu` is cleared (reverts to `menu`).
2. The folder is moved to `~/.config/herdr-app/mods-disabled/<name>` (Herdr only loads `mods/`).
3. Changes are recorded in `mods-disabled/.mod-manager.json`; re-enabling moves the folder back and undoes those changes (locating the node by `id`) without overwriting later user edits.

## Placing and removing

- Install adds the mod to the layout on screen (`place()` in `main.js`): clones replace their original, others follow the JSON block in `RECIPE.md`, then `mod.json` `place`, then the sidebar. Mods with an `overlay`/`palette` and no recipe block, and helpers only their siblings name, add nothing. A shipped layout is cloned first (`layout.clone`). A layout Herdr refuses is written back.
- Never place into the `panel-body` stack: its children are invisible unless the tab bar mod has a button for that id.
- Changes go in `.mod-manager.json` under `placed[mod][layout]` (`insert`, `wrap`, `swap`, `field`); `disableInLayout` reads them to bring back what was replaced. Delete passes `remove: true`, so blocks go instead of hiding.
- The recipe's spot is kept in the source record (`spot`) for **Add to layout** later.

## Browse, install, and update

- The index is cached in `mods-disabled/.mod-manager-cache/index.json`; it is re-fetched when opening the screen, on the refresh button, and once per day by `usage-status`.
- Install: downloads the repo tarball at `headCommit` (`curl` + `tar`, in `.mod-manager-cache/dl-*`), shows what the code reaches (network, programs, files outside the folder), and prompts for confirmation. A taken name becomes `name-2` with renamed paths. Keys are merged without overwriting user bindings.
- The origin of each install is stored in `mods-disabled/.mod-manager-sources.json`: `key`, `modName`, `commit`, `tree` (git hash of the published folder before renaming), `localTree` (hash of the installed folder to detect local edits), `remoteCommit`/`remoteTree` (last commit checked on GitHub).
- The index's `headCommit` is for the entire repo and changes for any commit. If it changed, one call per listing to `api.github.com/repos/<repo>/contents/<path>/mods?ref=<commit>` returns the hash of each mod folder. An update exists only if the hash differs from `tree`; otherwise `commit` advances. The local hash is computed with `git` in a temporary repo (`.mod-manager-cache/dl-git-*`) and matches GitHub's. After a 403/429, it backs off for 1 h. Pure logic (`updateState`, `resolveSource`, `lookupsNeeded`) lives in `catalog.js`. Updating prompts: **Replace** (backup in `mods-disabled/<name>.old-<time>`, restored if `herdr-app check` fails), **Keep mine as a clone** (`herdr-app do mod.clone` to `<name>-mine`, then replace), or **Cancel**.
- `mods-disabled/.mod-manager-updates.json` (`checkedAt`, `count`, `names`) is read by `usage-status` for the puzzle badge. The format is shared: if changed here, update it there too.
- Delete (trash icon): removes from layouts (blocks are removed, not hidden), then moves the folder to Trash (`mv` to `~/.Trash`, Finder via `osascript` if denied; `gio trash`/`rm -rf` on Linux) and deletes disable and source records.
- Do not Link mods maintained by `sync.sh` from a local repo: update and sync will overwrite each other.

- Reload all: Herdr has no reload command, so it runs `touch -c` on every `mods/*/main.js` (a new mtime alone triggers hot reload), this mod last because its own reload ends the task. It is blocked while a row is busy or a prompt is open.

Also opens via the puzzle icon in the status bar, which `usage-status` (`herdr-usage-status` repo) displays when this mod is installed, along with the update count.

Herdr's native Settings screen does not accept mod sections, which is why this mod is its own dialog.

## Rule: always update Herdr's live folder

After **any** change here:

```sh
./sync.sh
node --test test/
```

`sync.sh` copies `mods/mod-manager` to `~/.config/herdr-app/mods/` and runs `herdr-app check`. Do not edit the live folder directly.

Note: running `sync.sh` in any repo puts its mods back into `mods/`, which re-enables a disabled mod.

## Skill

The `herdr-publish` skill is in `.agents/skills/herdr-publish/SKILL.md`.
