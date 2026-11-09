# Item icons

Items are shown as **picture icons**, never emoji. Every item has an **icon id** (the `Icon` field of the item definition); the picture for it is a
file named after the id. Making the pictures is a separate job: this note is everything that job needs. Nothing in the game waits for a picture: while
a file is missing the client draws a placeholder tile (see below), so files can be added one by one, in any order, at any time.

## Where an icon id comes from

An icon id is the **file name without `.png`**, `[a-z0-9_]+`. It is derived, nothing has to be authored:

- Blank `ItemTemplate.Icon` (the normal case): `dotnet run --project tools/LocationSync -- build` fills it with `<local id>_<snake_case name>`, the id as
  written in `location-data.json` (before the location's id offset): item 17 "Field Hand's Pitchfork" -> `17_field_hands_pitchfork` (apostrophes dropped, every
  other run of non-alphanumerics becomes one `_`). It lands in `server/src/Data/config/items.json`; nothing is authored in the Sheet.
- An authored `Icon` wins (the `Icon` key of an item in `shared/maps/<mapId>/location-data.json`, column **N** of the Items tab of the `WebrpgConfig` sheet):
  use it to re-point an item to another file, or to let several items share one picture. It is the full file name stem too.
- The list of ids of a map is the `Icon` of its items in `items.json`; `tests/ItemIconKeyTests.cs` fails when a shipped item has no file.

## The file

| | |
|---|---|
| Where | `shared/icons/items/<icon id>.png` (served as `/icons/items/<icon id>.png`; the dev server, nginx and the Docker stack mount `shared/icons`) |
| Made by | the icon artist; the current set (43 items of `dion_world`) and its prompts are described in `shared/icons/items/README.md` and `prompts.json` |
| Format | PNG, **256 x 256 px**, square, a full-bleed hand-painted picture with its own background colour (Lineage 2 style item art) |
| Shown at | 36-64 CSS px in the gui (inventory, rows, detail bar), 24 px for the loot lying on the ground |

That is all: no manifest, no atlas, no registration. A file that exists is used; a file that does not exist is not an error. A new item needs only
`<TemplateId>_<snake_case name>.png` dropped into `shared/icons/items/`.

## What the client draws around it

The picture fills its square whole and is clipped by the corner radius of the cell (the border stays around it). While the file is missing or still loading, a **placeholder tile** is drawn instead: a faint tint with a border
and the first letter of the item name, coloured by the item's category (the data has no rarity yet, so the category is what the border says):

| Category | Rule | Border / letter colour |
|---|---|---|
| weapon | `EquipSlot` = Weapon | copper `#d08a5a` |
| armor | `EquipSlot` = Armor | steel blue `#7fa6c8` |
| consumable | the item carries `use` parameters (potions, food) | green `#7fbf7f` |
| material | everything else | parchment grey `#b7ac8f` |

Selection and the stack count are drawn by the cell, over the picture. There is no rarity frame to paint into the art. (If a rarity field is added to the
item data later, the client will tint the cell border by it; the icon files do not change.)

## Where it is used

Inventory cells and the detail bar, the paper doll's worn-item cells, merchant and crafting rows, and the loot lying on the ground. Quest reward items and
recipe results carry the id on the wire too (`rewardItemIcon`, `resultItemIcon`; `docs/PROTOCOL.md`, "Item icons"). Skill and hotbar icons are not part of this.

## Checking the result

`window.__game.gui()` on a `?test=1` page lists the inventory cells; the picture of an icon id is loaded exactly once per page load (`/icons/items/<id>.png`
in the network log). A 404 for a file that is not made yet is expected and the client does not retry it until the page is reloaded.

Code: `clientJS/src/logic/itemIcons.js` (id, categories, placeholder letter), `clientJS/src/gui/render/iconStore.js` (lazy loading),
`clientJS/src/gui/render/itemIcon.js` (the widget with its placeholder), `clientJS/src/world/tokenFrames.js` (`loot`, the ground token).
