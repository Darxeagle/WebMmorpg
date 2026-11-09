# LocationSync

Syncs per-location `location-data.json` files (one per `shared/maps/<mapId>/` folder) against the
"WebrpgConfig" Google Sheet — a layer that sits *above* [GameDataSync](../GameDataSync/README.md), which
still does its own separate, unchanged Sheet -> `Data/config/*.json` pull for the server to load.

## Why this exists

Hand-editing specific Sheet cells/rows (via the Sheets API/MCP tools) to add a new location's content kept
producing off-by-one row mistakes — clobbering an unrelated row, or appending starting one row too early/
late. This tool removes the row-position arithmetic entirely:

- **Push** and **pull** always operate on a table's *entire* data range — clear + rewrite (or read)
  everything, never a specific row. There is no "which row do I touch" step to get wrong.
- A **diff** command previews exactly what a push/pull would change, read-only, before you commit to it.
- Every location's ids are authored as small local numbers (1, 2, 3, ...) in its own private namespace —
  push offsets every id (primary key *and* cross-reference) by `LocationId * 1,000,000` when writing to the
  sheet, so two locations' own local ids can never collide regardless of authoring order, without needing
  a game-designer to coordinate a global id range with anyone.

## Workflow

1. Author (or edit) `shared/maps/<mapId>/location-data.json` directly — see "File format" below. Local ids
   start at 1 per table; `LocationId` starts at 0 (unassigned).
2. Run `diff` to preview what a push would change.
3. Run `push`. On a location's *first* push, it's assigned the next free `LocationId` (max existing + 1)
   and that gets written back into the JSON file automatically — nothing to pick or coordinate.
4. Run GameDataSync as usual (`dotnet run --project tools/GameDataSync`) to pull the now-updated Sheet down
   into `Data/config/*.json` for the server to load.

Running `pull` regenerates every tracked location's `location-data.json` straight from the Sheet (local ids
de-offset back out) — for recovering from a hand-edit made directly on the Sheet, or just to confirm a push
round-trips byte-identically.

## Offline build (no Sheet, no credentials)

```
dotnet run --project tools/LocationSync -- build [mapsDir] [outputDir]
```

`build` compiles the tracked `shared/maps/*/location-data.json` files straight into the eight location-owned config
files the server loads (`items.json`, `npcs.json`, `equipment.json`, `resourcenodes.json`, `recipes.json`,
`poispawners.json`, `quests.json`, `triggers.json`; default `outputDir` = `server/src/Data/config`). It never talks to
Google. `skills.json` and `skill_casts.json` are NOT touched (monsters reference skill casts by their global
`SkillTemplateId`, which build checks against `skill_casts.json`). The output is what `GameDataSync` would write for the
same Sheet content: same record types and JSON options (indented, default names, numeric enums), the flat NpcLoot /
MerchantStock rows embedded into their NPC, Drive art links (`https://lh3.googleusercontent.com/d/<fileId>`) rewritten to
`/art-cache/<fileId>.png` (the file must exist in `shared/art-cache`), and rows sorted by id.

Build fails (and writes nothing) on: a location without `LocationId`, a local id outside 1..999999, a loot/shop row for a
missing NPC, a duplicate id, or any dangling reference (quest giver / objective / prerequisite / reward item, loot and shop
items, camp templates and bosses, resource-node yields, trigger links, Track groups, missing art file). The same checks
run in `tests/LocationSyncBuildTests.cs`, which also asserts that the checked-in config is exactly what `build`
produces, so a stale config fails the test run: after editing a `location-data.json`, run `build` and commit the result.

**The live Google Sheet was NOT changed by `build` (nor by the Hearthfield rework).** Until the Sheet is updated with
`push`, running `GameDataSync` would overwrite the config with the OLD Sheet rows (the removed starter_village / dungeon
content would come back). Clean the old rows out of the Sheet, `push`, and only then use `GameDataSync` again.

**An NPC's animated sprite** is authored as `Params.Sprite` (`{"Set": "wolf", "Scale": 0.7, "Brightness": 1.15, "Contrast": 0.9, "Hue": 0}`): a JSON key inside the existing
`Npcs.Params` cell, so there is NO new Sheet column and `GameDataSync` / `push` / `pull` carry it as they carry every other Params key (neutral numbers are left out). `build` checks the
set id, that `shared/sprites/<id>/set.json` exists, and the ranges (Scale and Brightness above 0 up to 4, Contrast 0 to 4); what the numbers mean: `clientGodot/docs/sprites.md`.

### The id rules (shared by `build`, `push` and `pull`)

Every id in `location-data.json` is LOCAL (1..999999) and is shifted by `LocationId * 1,000,000` (`IdOffset.cs`); `0`
in an optional reference means "none" and is never shifted. The offset reaches every primary key and every reference
(quest giver, prerequisites, `ExtraRequiresQuestIds`, reward item, objective target, loot, shop, camp template and
`BossTemplateId`, resource-node yield, recipe result), plus two ids that live inside other fields:

- **Quest `TurnInNpcTemplateId`** (Quests column S): the NPC a quest is handed in to; shifted like the giver, `0` (= the
  giver) stays `0`. `build` rejects a non-zero value that names no NPC or a Monster (allowed: Civilian / Merchant / Guard).
  Together with the free text `CompletionText` (column T, blank = none) these are the **last two columns of the Quests
  tab, now A-T (20 columns)**. The Sheet owner must add the headers/columns S and T to the Quests tab before the first
  `push` (push writes 20 columns); until then `GameDataSync` reads blank S/T as 0/null, which is harmless.
- **Quest `ObjectiveTemplateId`**: shifted for Kill / Talk (NPC), Collect (item) and Gather (resource node);
  **not shifted for Track**, where it is the `GroupId` of a Discover trigger (a free-standing number, global in the game),
  nor for **None** (0 stays 0). The later kinds: **Equip / Sell / Buy / Craft** (an item id; Craft = the recipe's result
  item) and **EnterZone** (a ZoneEnter/PointEnter trigger row id) are shifted, 0 meaning "any" stays 0 for the first
  four; **UseSkill** is a global skill-cast id (0 = any) and is never shifted. `build` checks each target exists
  (UseSkill: a player skill, not an auto-attack; EnterZone: a ZoneEnter/PointEnter row; Craft: a recipe result, checked
  only once the config has any recipe).
- **Quest `GrantItemTemplateIds`** (Quests column V, comma list of item ids, blank = none): the starting kit handed out on
  accept (one of each, skipping what the player already owns). Each id is shifted and must name an existing item.
- **Quest `Repeat`** (Quests column W: `None` / `Daily` / `Rotating`, blank = None): a repeatable quest (the bounty board). `build`
  rejects a repeatable quest used as anyone's `RequiresQuestId` / `ExtraRequiresQuestIds` or as a vendor `RequiresQuestId` gate
  (re-accepting it would flip it off Completed and re-lock that). The Quests tab is now **A-W (23 columns)**; the Sheet owner adds
  the W header (`Repeat`) before the first `push`.
- **Quest `ObjectiveKind` `None`** ("go and hand this to X"): a quest with no objective, ready to turn in the moment it is
  accepted. `build` requires `ObjectiveTemplateId` 0, `ObjectiveCount` 0 and a `TurnInNpcTemplateId` that is non-zero and
  not the giver (otherwise it would be accepted and handed in at the same NPC at once); every other kind still needs
  `ObjectiveCount` > 0. The Sheet's Quests column F takes the name `None` like any other kind.
- **Trigger `Value`**: shifted only for `SpawnAmbush` (an NPC id as text) and `ToggleHazard` (the linked Hazard row's
  TemplateId as text), so these two are authored as LOCAL ids like every other reference. Every other `Value` (damage,
  multipliers, lore and clue text) and all trigger `Params` (including `GroupId` / `PointOrder`) are left alone.
- `NpcParams.SkillTemplateId` is a global skill-cast id and is never shifted.

Art links in `location-data.json` stay in the Sheet form (Drive URLs); `build` converts them.
`ResourceNodes` used to be pushed in a 10-column layout that GameDataSync does not read; it now uses GameDataSync's 15
columns (with art links and Size).

## Running

```
dotnet run --project tools/LocationSync -- <push|pull|diff> [spreadsheetId] [serviceAccountKeyPath] [mapsDir]
```

All arguments are optional:
- `spreadsheetId` — defaults to the WebrpgConfig sheet id.
- `serviceAccountKeyPath` — defaults to `GOOGLE_APPLICATION_CREDENTIALS`, then
  `tools/LocationSync/service-account.json`. **This key needs Editor (write) access** to the sheet, not
  just Viewer — GameDataSync's own read-only key works fine once re-shared as a writer (see its own
  README's one-time setup for how to create/download the key itself).
- `mapsDir` — defaults to `shared/maps`. Every immediate subdirectory with a `location-data.json` in it is
  treated as one tracked location.

`push`/`pull` request full read/write Sheets access; `diff` requests read-only access.

## File format

```jsonc
{
  "LocationId": 0,               // 0 = unassigned; push fills this in on first run
  "MapId": "example_location",
  "DisplayName": "Example Location",
  "Npcs": [ /* NpcTemplate rows, local TemplateId starting at 1 */ ],
  "NpcLoot": [ /* {NpcTemplateId, ItemTemplateId, Chance, MinCount, MaxCount} */ ],
  "MerchantStock": [ /* MerchantStockEntry rows */ ],
  "Items": [ /* ItemTemplate rows */ ],
  "Equipment": [ /* EquipmentTemplate rows, sharing an Item's TemplateId as usual */ ],
  "ResourceNodes": [ /* ResourceNodeTemplate rows */ ],
  "Recipes": [ /* RecipeTemplate rows */ ],
  "PoiSpawners": [ /* PoiSpawnerTemplate rows (the "PointsOfInterest" tab) */ ],
  "Quests": [ /* QuestTemplate rows */ ],
  "Triggers": [ /* TriggerTemplate rows — hazards/traps/fixtures; see game-design/LOCATIONS.md §1.6. Value is a LOCAL
                   id (offset like the others) for SpawnAmbush / ToggleHazard only; a Track quest's
                   ObjectiveTemplateId is a Discover GroupId and is never offset (see "The id rules") */ ]
}
```

Every array is optional — omit (or `null`) any table this location doesn't author. Field names and shapes
match the corresponding `GameData.Contracts` record exactly (System.Text.Json, enums as their string name —
e.g. `"Kind": "Merchant"`, `"ObjectiveKind": "Kill"`). `LocationMapId` on Npc/ResourceNode/PoiSpawner rows is
ignored on push (always forced to this file's own `MapId`) — no need to repeat it per row.

Every id field — a table's own primary key *and* any field that references another table's row (e.g. a
Quest's `GiverNpcTemplateId`, a PoiSpawner's `TemplateId`) — is LOCAL to this file. Push offsets all of them
by this location's `LocationId * 1,000,000` together, so cross-references inside one location's JSON stay
internally consistent after offsetting. A `0` in an optional reference field (`RequiresQuestId`,
`BossTemplateId`, etc.) always means "none" and is never offset.

**Referencing another location's already-real (non-local) id** — e.g. a `PoiSpawners` row reusing an
existing Monster template that belongs to a *different* location (including an archived one — the
template row itself is untouched, only its map got unloaded) — needs the opposite of the usual local-id
convention: push always adds this file's own offset to `TemplateId` unconditionally, with no way to say
"this one's already a real id, don't touch it." Write `realId - LocationId * 1,000,000` instead of the real
id directly, so the offset added back on push lands exactly on the real id again. Confirm the result by
re-reading the synced `server/src/Data/config/poispawners.json` after `GameDataSync` and checking the
row's actual `TemplateId` matches what you intended — this is easy to get backwards.

## Legacy data

Every location that predates this tool keeps its existing (small, non-namespaced) ids untouched — push never
rewrites a row it doesn't recognize as belonging to one of `mapsDir`'s tracked locations, and preserves such
rows completely raw (not even re-serialized through this tool's own row format) so they can never be subtly
reformatted by a push they weren't part of. A current row this branch's schema can't even parse (e.g. an
enum value only a not-yet-merged branch's `GameData.Contracts` defines) is treated the same way — it could
never be a row this tool itself wrote, so it's unconditionally legacy.

## What this doesn't do (yet)

There's no "remove a location" command — deleting a `location-data.json` file and pushing does **not**
delete that location's rows from the Sheet (they'd have no tracked location to attribute them to, and would
incorrectly be preserved as legacy forever). Removing a location today means manually clearing its rows
from the Sheet's tables directly, plus its row in the "Locations" tab.
