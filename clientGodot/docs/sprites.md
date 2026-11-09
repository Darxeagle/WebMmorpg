# Animated sprite sets (one row of frames + a mirror)

**A character set is ONE row of animation frames** (idle, walk, windup, strike) drawn facing right, and the client mirrors it for
left (`face.stored: [E]`, `face.mirror: {W: E}`). That is the owner's decision of 2026-10-25; it replaced the 4-way sets (S, E, N
drawn, W mirrored) of 2026-10-20, which needed AI-redrawn front and back views. The set format 1 and its rules R1-R10 did not
change: `SpriteSetDef` still accepts up to 8 stored sectors, which is why the rules below speak of 8 sectors, and a multi-row set
behaves exactly as before (see "Directions"). The only shipped set (the Warlord) is one row.

A token can draw an **animated sprite set** instead of its one static sprite. The static sprite stays the
first-class fallback (nearly every NPC, every resource node and all loot are static); a set is an upgrade that is used only
when it exists, is loaded and passed validation. The contract with the offline pipeline (`art/scripts/sprite_pipeline/`, the
only coupling between the two) is set format 1: its rules R1-R10 are in `art/scripts/sprite_pipeline/README.md` ("The format
rules R1-R10"), enforced on the Python side by `art/scripts/sprite_pipeline/setformat.py`. How the art itself is made:
`art/scripts/sprite_pipeline/README.md` (generation, registration, validation), `art/scripts/mannequin/README.md` (3D pose
guides) and the deleted docs/SPRITE_VIEWS_OPENPOSE.md (see git history; how the old 4-way Warlord was made; historical).

* **A set** = `set.json` + one or more RGBA atlas PNGs. Atlas columns are the sheet's named poses (`idle`, `step_a`, `step_b`,
  `windup`, `strike`, `hit`), rows are the stored directions; every cell has the same size (a multiple of 16), the feet at
  `pivot` (`pivot.x == cell.x / 2`) and a clear border. `clips` build named animations from poses (`idle` is required; `walk`,
  `run`, `attack`, `cast`, `hit`, `gather` are used; `death` is ignored, a dead actor is removed at once), `skills` says which
  clip a cast plays (skill id, then skill class, then `default`), `motion` gives a procedural vertical bob. `SpriteSetDef`
  (`src/logic/sprite_set_def.gd`) is the one pure parser and enforces EXACTLY the contract's rule list **R1-R10** (the
  sprite pipeline README's section "The format rules R1-R10"; the Python validator `art/scripts/sprite_pipeline/setformat.py`
  enforces the same list with the same constants): `format`/`id` pattern, `scale`, `cell` (multiples of 16), `pivot` (integers, `x == cell.x / 2`,
  `0 <= y < cell.y`), `pick` (required, `y == 0`, `x == -w / 2`), `face`, `sheets` (plain file names, sizes = poses x rows of
  cells, sides <= 2048, pose names unique across the set), `clips` (`idle` required, `loop` required), the optional fields. A
  broken rule makes the set ignored (the token keeps its static art, one `push_warning` lists every broken rule) and each
  message starts with its rule id: `R4: pivot.x must be cell.x / 2 = 64, got 60`. R10 (no null anywhere) is the producer's rule:
  the client strips nulls before it validates, so it never reports one (a null left inside a list survives `Wire.strip_nulls`,
  which keeps list slots, and is refused by the rule of that slot). The contract test is `tests/test_sprite_set.gd`: it
  breaks every rule on purpose, then runs the shared negative cases (`art/scripts/sprite_pipeline/tests/fixtures/set_cases.json`,
  mutations of the pipeline's own fixture `sprite_set_fixture/set.json`; the same list the Python suite runs, and it asserts that
  a refused case's errors contain a message starting with the case's rule id) and parses the pipeline's fixture set and checks
  its atlas. There is no copy of those fixtures in this project; the test reads them through the repo-relative path and says
  SKIPPED when `art/` is not next to it.
* **Facing of a one-row set** (`SpriteSetDef.is_one_row()`, `stored.size() == 1`). The figure is NOT turned by the 8-sector table below. `ActorAnimator`
  flips it with `WorldSpace.facing_left(heading, cam_right, previous)`: left / right by the horizontal component of the heading against the
  camera's right; and, the owner's 1-degree rule, while the angle between the heading and the vertical screen axis (straight toward or away from
  the camera) is below 1 degree (`WorldSpace.FACING_VERTICAL_DEG`, `|dot| < sin 1 deg`) the previous facing is kept; beyond 1 degree it switches
  by the sign of the horizontal component. A zero heading keeps the previous facing (a new view faces right). `ActorAnimator.sector` stays -1 for
  such a set. The same `facing_left` flips static art (`ActorView._flipped`), so everything on the screen agrees. The cost is deliberate: walking
  straight up or down shows a side profile and strikes toward or away from the viewer look sideways. The clientJS twin is `facingLeft` +
  `ActorAnimator` (`clientJS/src/world/`).
* **Directions (multi-row sets).** 8 sectors on the *screen*, counted counter-clockwise from the viewer: 0 S (faces the viewer), 1 SE,
  2 E (screen right), 3 NE, 4 N (faces away), 5 NW, 6 W, 7 SW. `WorldSpace.facing_sector(heading, cam_right, previous)` picks
  the sector from the actor's heading against the camera's right on the ground, with +-6 degrees of hysteresis (`facing_left` is used for static
  art and one-row sets). A set stores 5 rows (S, SE, E, NE, N) and draws the other three **flipped** (`face.mirror`, the shader's `flip_h`); sets
  with 8, 4, 2 or 1 stored rows work too (a sector without a row takes the nearest one). A heading of zero (an NPC that never
  moved) faces the viewer. The heading is `ActorModel.facing_dir`: set by every move leg, and now also turned toward the target at
  `CastStarted` (the target, or the ground point of a ground skill) and toward the node at `GatherStart` -- **for static art too**,
  so a monster flips toward its victim.
* **How a set is attached to a monster: the template names it (since 2026-10-26).** `NpcParams.Sprite` (`shared/GameData.Contracts/SpriteParams.cs`, a JSON key inside the
  Sheet's `Npcs.Params` cell, so no new Sheet column; authored in `shared/maps/<map>/location-data.json`, built into `npcs.json` by `tools/LocationSync build`) holds
  `Set` (the set id, `shared/sprites/<id>/set.json`) and four numbers that make THIS monster's sprite out of the shared source: `Scale` (size multiplier around the feet,
  1 = as drawn), `Brightness` (colour multiplier, 1 = as drawn), `Contrast` (spread around mid grey, 1 = as drawn), `Hue` (rotation in degrees, 0 = as drawn).
  Neutral numbers are left out of the cell: `{"Set": "wolf"}` draws the set as made. One source, many monsters: the three Hearthfield wolves are `wolf` as a lighter cub at the
  drawn size (scale / brightness / contrast `1 / 1.15 / 0.9`), a greywood wolf at `1.3`, and a dark rust-brown blighted one (`1.5 / 0.75 / 1.2 / hue 150`). LocationSync's build checks the id, that
  `shared/sprites/<id>/set.json` exists and the ranges (scale and brightness above 0 and up to 4, contrast 0 to 4). The spawn packet carries `sprite: {set, scale, brightness,
  contrast, hue}` (only when a set is named); `NpcModel.sprite_set_id` / `sprite_look` (`SpriteLook`, numbers clamped, hue wrapped) hold it and `NpcActorView._sprite_set()` asks
  `Assets.sprite_set_by_id(id)`, which loads `/sprites/<id>/set.json` directly, without the index. The scale sizes the cell's quad AND the set's `pick` rect, the ring, the
  shadow and the plate height (`BillboardBody.set_look`, `TokenView._look_scale`); brightness / contrast / hue are the shader's `look_grade` / `look_on` (hue about the grey axis,
  then brightness, then contrast around linear 0.21; skipped while neutral), per body material like every other uniform. Only an animated set takes a look (a static sprite
  ignores it). The clientJS twin (`clientJS/src/world/spriteLook.js`) draws the scale with the view's `scale` and applies the colours ONCE to a graded copy of the set's sheets
  (`SpriteSets.forId`, cached per set and colours, same maths in linear light). `gallery.tscn --only=wolves` shows the three wolves.
* **The older way, still working: attached by art link (no server change).** `Assets.sprite_set_for(art_url)` returns the set that replaces the art at
  `art_url` (an NPC's `imageLink`), or `null`. The map comes from `/sprites/index.json`
  (`{"format": 1, "sets": {"<imageLink>": "/sprites/<id>/set.json"}}`), fetched once per session; an absent index means "no sets"
  and is asked for again at most once a minute (no 404 storm). `index.json` and `set.json` are re-fetched every session, the
  atlas PNGs (content-hashed names) are cached like all art. `/sprites/` is read straight from `shared/sprites/` when running
  from the repo, like `/maps/` and `/art-cache/`. Sheets go through the ordinary `get_texture` path (alpha-edge fix, mipmaps) and
  must be exactly the size `set.json` declares. Tests and tools register a set without a network with
  `Assets.put_sprite_set(art_url, def, sheets)`.
* **Players.** One set for every player, bundled at `res://assets/player/<id>/set.json` (+ its hashed atlas, a normal imported
  texture: mipmaps on, detect-3D off, lossless); `<id>` is the setting `Config.player_set` (default `warlord`; `--player-set=<id>` or
  `WEBRPG_PLAYER_SET` picks another bundled one (none exists now); `Assets.player_set_path(id = "")` builds the path after checking the id against the contract's id
  pattern). `Assets.player_sprite_set()` is `null` while the files are absent, unparsable or
  invalid, or while the atlas is not imported: players then render exactly as before, with the 29x72 sprite. It is used the moment
  the files are there (no switch). **The pilot set IS bundled since 2026-10-17** (the Warlord, every player's default look, chosen by the owner after he
  had seen the final set; made by `art/scripts/sprite_pipeline`, copied by `export --bundle-to`; since 2026-10-25 it is
  ONE row (the E row of the former S/E/N atlas, cropped: 4 poses idle, walk, windup, strike, no `hit` clip, 128 x 112 cells, a 512 x 112
  atlas; `meta.source` "human_warrior_1, one row E"); the 4-way atlas of 2026-10-20 is in git history (`0a4330c7`);
  `test_the_bundled_warlord_set_is_a_valid_contract_set_with_its_atlas_imported` guards it).
  It is the only shipped set: `shared/sprites/index.json` maps no NPC art to a set now. The alternative player sets
  (`sentinel`, `recruit`, `recruit3dx`) and the NPC set `guard` were removed on 2026-10-20; they are in git history. The
  world tests pin the default player set and start from the static player (`Assets.put_no_player_sprite_set()` in
  `WorldTestCase.before_each`) and the ones that want the shipped set call `Assets.clear_sprite_sets()` first. Replacing the set = rerun `export` and copy the two files (a new
  hash name per atlas; delete the old `.png` + `.png.import`). A web export has to pack the `.json` as well (there are no export
  presets in the repo yet).
* **Rendering.** `BillboardBody` has a *cell mode* (`show_cell`, then the per-frame `set_cell`): still ONE quad and ONE shader per
  entity, one extra uniform `body_cell` (identity by default, so static tokens are untouched), no instance uniforms. The quad is
  the whole cell, constant for the set; the picture is flipped around the pivot column. **No halo** for animated sets (the owner's
  decision; hostility is read from the name plate and the selection ring, which `TokenView` draws only while the actor is
  the selected target). What is clickable (`pick`), the selection ring and the blob shadow (`footprint`) and the
  plate height (`plate_height`) come from the set and never follow the current frame; an unchanged cell pushes nothing to the
  material. `TokenView._refresh` takes the animated branch only when all the set's sheets are loaded; until then (and whenever the
  set goes away) the static path runs, so there is no flash of a disc.
* **Animation.** `ActorAnimator` (`src/logic/actor_animator.gd`, pure, one per animated view, fed through one reusable
  `AnimInput`) picks `(clip, frame, row, mirrored, bob)` each frame. Priority: cast/attack > gather > hit > walk (or run) > idle;
  a missing clip skips its state. The attack shows the wind-up while the cast timer runs (frames spread over `[0, strike)`), the
  `strike` frame at `castEnd` and the rest of the clip after it (the strike pose is held at least 250 ms); a hit flinches at most
  every 700 ms and never during a cast; walking continues between the legs of a route and stops at the predicted arrival of the
  last leg; the walk cycle's rate is speed / `ref_speed`, clamped 0.5..2; each actor idles with its own phase. The bob is a few px
  of vertical offset (`BillboardBody.set_bob`: added to the shader's `lift_px`, the picture only, not the rects). The walking
  rock (`motion.walk_sway_deg`, `BillboardBody.set_sway`, the shader's `sway_rad`) tilts the picture about the feet, one full
  left-right swing per walk cycle; with a ONE-frame walk clip (the Warlord: the stride pose only, like RpgGodot's run pose) hop and
  rock are what make it walk. That is the owner's decision, not a shortcut: he rejected AI-drawn multi-frame walks twice, and
  every shipped set uses one drawn walk frame. New
  `ActorModel` fields feed it, written by the combat handlers: `cast_skill_id` and `cast_class` (resolved once per cast from the
  skill catalog) and `last_hit_ms`. (Who a cast or a gather is aimed at is not kept: the handler turns the actor toward it when
  the packet arrives, `CombatHandlers._face_point`.)
* **Synthetic sets, no art.** `ProcSpriteSet` (`src/world/proc_sprite_set.gd`) builds a valid set in code: the figure's hue is the
  sector, a white wedge points the way that sector faces on screen, pips count the pose; it always emits a complete set (every
  field the rules require) and `{"gather": true}` adds a gather clip. The tests, the UI sheet's WORLD TOKENS (four animated
  NPCs: walking, winding up an attack, gathering, looking at screen-left) and the gallery use it (`04e_sprite_states`). Both catch an NPC "in the middle of" a state
  with the same helper, `WorldStage.freeze_in_state(npc, "walk"|"windup"|"strike"|"gather"|"hit"|"idle", toward)`, which writes
  the model fields the combat packets write.
* **Not done.** A web export (decode hitch and GPU memory of an atlas on web are unmeasured; out of scope so far), a halo for
  animated sets, a hostility cue for an animated NPC that is not the selected target (open problem: the ring is drawn for the
  selected target only), tiers and eviction (a plain per-set cache), a corpse or death clip (death = the actor is removed at
  once), tracking a strafing target while casting, resource node or loot sets, per-player looks (one set for every player until
  the owner decides on an appearance choice), a look on a static (non-set) sprite, a look on a player or on a resource node. Nothing visual has been
  checked by eye: UV orientation, the mirror, the 45 degree steps of the facing, the feel of the hysteresis and of the
  attack timing are all unseen, and neither the 2026-10-20 four-way Warlord nor `recruit3dx` has been seen in a running game.
  The one-row Warlord was seen once in the gallery (`04f_warlord_directions`: down, left, up, right, wind-up left, strike right, and walking up after
  left, which keeps facing left), not yet in a running game against the live server; the feel of the 1-degree rule while steering is unseen.
