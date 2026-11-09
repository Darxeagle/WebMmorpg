# world-map: the seamless world as a picture, square by square

A small local web tool. The game world is going to be ONE big map made of identical square zones with seamless borders. This tool paints
the world as a **visual reference** (for the level-designer, a later step; no integration yet) with OpenAI image edits, in three modes,
and keeps everything in a plain folder structure.

```bash
python tools/world-map/server.py              # real generator (needs OPENAI_API_KEY in the environment), then open http://127.0.0.1:8765/
python tools/world-map/server.py --fake       # procedural pictures, no network, no cost: to try the page
python -B -m unittest discover -s tools/world-map/tests      # 20 tests, no network
```

Python 3 with Pillow, numpy and requests (what `art/scripts` already uses); no `npm`, no downloads. The key is read from `OPENAI_API_KEY` by the
server only (never by the page, never logged or written). The server listens on 127.0.0.1 only and refuses a POST without its own header or with a
foreign `Host`, so a web page in another tab cannot spend your money.

## The grid

* One zone square = **8800 world units** (`core.SQUARE_UNITS`): half of Hearthfield's side (x and y -8800..8800), a quarter of its area.
  Hearthfield is therefore the 2x2 block of cells -1..0. Cell (gx,gy) covers x in [gx*8800, (gx+1)*8800), y likewise (y grows down, like the maps).
* The world is unbounded: cells exist when they have a picture. The **world plan** window is cells -4..4 (79,200 units across).

## The page

Header: world, spend against the cap. Map: drag = pan, wheel = zoom, click = select a square, Ctrl+click = add to the selection; colours: empty / planned
(blue) / generated (green) / imported (violet), amber dashes = the plan was redone after the detail was drawn. The orange frame is the window the
chosen mode would send. "Show" switches between the best picture, the plan layer and the detail layer; "seam marks" paints each border between two
detail squares green / amber / red. The side panel has the three modes, the selected square (every version, click one to make it the active one,
`clear`), a 3x3 mosaic around it (with an optional gap) with the seam numbers, the world settings and the recent runs.

**Pasted pictures.** Ctrl+V pastes a picture from the clipboard at the centre of the view (any size, kept up to 4096 px). It becomes part of the **reference** of
every call whose window it touches: it is drawn into the collage UNDER the generated tiles, so it shows where squares are empty or are being redone (to guide a
square that already has a picture, clear it first or "treat as empty"); the prompt then says that parts of the picture are sketches to follow. **Shift+click** picks a picture (a plain click picks a square, Ctrl+click adds a square to the selection); Shift+drag moves it, a corner scales, the round handle rotates (Shift = 15 degree steps), numeric fields, lower / raise, Del deletes
(the file stays in `overlays/`). "Show pasted pictures on top" only changes the drawing order on the page. Positions are in world units, so a picture keeps its place when you zoom.

**Delete** removes the selected squares' pictures: the detail first, and on the next press the plan (a selected token or picture is deleted instead; a plain click on a square deselects them).

**Tokens** are for judging scale and are not sent to the model: "Add player token" (the Warlord's idle frame from `shared/sprites/warlord`) and any NPC / monster art
from `shared/art-cache` (the gallery in the panel). They are drawn at the game's scale: 1 sprite pixel = 1 world unit, feet on the point (the client draws ground
and tokens at 1 px per unit at zoom 1). "Zoom 1:1" sets the view to that scale (8800 screen px per square), "Fit 9x9" goes back. Drag a token to move it, Del removes it.

**Every paid call is two steps.** `Prepare` builds the exact reference picture, shows it with the full prompt (editable) and the estimated cost,
and spends nothing. `Send` makes the call (15-40 s). Nothing is ever overwritten: a result adds a version; the new one becomes the active one.

## The three modes: what is sent

All three: `POST /v1/images/edits`, model `gpt-image-2.5-flare` (the repo's default), quality `low`, `image[]` = ONE collage picture (plus the world's
optional `style.png` as a second one), a `mask`, and a prompt built in `core.prompt_for` from the world brief + the style text + your extra text.
The exact prompt of every run is in `runs/<id>/prompt.txt`.

| Mode | Window | The collage (reference picture) | Mask | What is kept |
|---|---|---|---|---|
| **World plan** | cells -4..4 (9x9) | a flat grey canvas; known squares (e.g. imported) pasted in | none when nothing is known | the 81 cells cut out of the answer, as `plan` layer (only the empty ones) |
| **Extend** | 9x9 centred on the selected square | the window: every known cell pasted (its detail if it has one, else its plan), every empty cell flat grey | transparent over the empty cells | the formerly empty cells, as `plan` layer |
| **Zone square** | the square plus **half of each neighbour** (2x2 cells centred on it; built as a 3x3 and cropped) | the neighbours' margin = detail else plan, **centre = its plan** (not an old detail; nothing if it has none), empty ones grey | transparent over the centre and the empty neighbours | the middle half, as `detail` layer |

Prompts in one line each: *plan*: paint an overview map of the whole world on the empty canvas, 81 equal zones, one clear dominant terrain per zone,
rivers / roads / coasts run on across borders; *extend*: paint only the grey areas, continue everything from the painted areas without a seam, no grey
may remain; *zone*: paint the centre square in full game-map detail following its rough plan, the neighbours stay as they are, join all four edges
seamlessly, no lines between squares. All three append the style text (default: top-down hand-painted gouache, no outlines / text / UI / grid) and
the scale sentence ("one zone is 8800 game units: about a big walled town with its fields and woods"). `Extra instructions` and "treat the selected
squares as empty" (regenerate selected squares in a plan mode) change the call; the world brief and style are editable in the settings.

`Mask` is a setting (default on). It was measured to help: see "Quality" below.

### Sizes and cost (measured on 2026-10-25, quality low, one call each)

| Size | Used for | Cost | Time | Stored square |
|---|---|---|---|---|
| 1408x1408 | cheapest; the size the art pipeline always used | $0.021 | 16-19 s | plan cell 156 px, zone 704 px |
| 2048x2048 (default for plan / extend) | | $0.026 | 24 s | plan cell 228 px, zone 1024 px |
| 2880x2880 (default for zone) | | $0.034 | 36 s | zone 1440 px (6.1 units per pixel) |
| 3072x3072 | refused: "exceeds the current pixel budget" (about 8.3 megapixels is the limit); costs nothing | - | - | - |

The estimate shown at Prepare (`core.estimate_cost`) uses the art pipeline's prices (text 5, image in 8, image out 30 USD per million tokens) with the token
counts measured above (1521 image tokens per reference, 255 / 397 / 659 output tokens for the three sizes); the ledger line uses the real `usage` of the
answer. Quality `medium` / `high` were not tried (art/CLAUDE.md: low unless the owner says otherwise), their estimate is a guess.

### Spending rules (art/CLAUDE.md)

Every world has a USD cap (default **$2**, settings); a call that would pass it is refused before it is made, with parallel calls reserving their
estimate (the pipeline's `Budget`). The spend is the sum of `ledger.jsonl`. A bigger paid batch (many squares) needs the owner's go: the page makes
one call per click on purpose, and there is no "generate everything" button.

## Folder layout (what a later level-designer step reads)

Default root `tools/world-map/worlds/` (git-ignored: pictures; `--worlds DIR` changes it). One folder per world:

```
worlds/<id>/
  world.json              settings, brief, style, per-cell records (below); written atomically
  ledger.jsonl            one line per paid call: run id, mode, size, est_cost_usd (the real cost), usage
  style.png | style.jpg   optional style picture (settings: "send style.png as a 2nd reference")
  overlays/<oid>.png      pasted pictures (never deleted from disk)
  cells/<x>_<y>/
    plan-<run>.png        coarse crop of a 9x9 reference (rgb, 156-228 px)
    detail-<run>.png      the zone square (rgb, 704-1440 px), or an imported picture's cell (run id i0001...)
  runs/<run>/             r0001.. = model calls, i0001.. = imports; failed calls keep only prompt + error
    run.json              mode, window {x0,y0,n}, centre, size, quality, mask, cells written, cost, usage, seconds, status
    prompt.txt  ref.png  mask.png  out.png    exactly what was sent and what came back (the whole picture, before cutting)
  runs/_draft/            the current Prepare (deleted after a successful Send)
```

`world.json`: `squareUnits` (8800), `planSize` 9, `zoneSize` 3, `brief`, `style`, `settings` (model, quality, size, zoneSize, budgetUsd, useStyleRef, useMask),
`nextRun`, `overlays` (`id, file, x, y` = centre in world units, `w` = width in units, `rot` = degrees clockwise, `nw, nh` = pixels), `tokens` (`id, kind player|art, name, x, y` = feet), and `cells["gx,gy"] = {"plan": {"active": "r0001"|null, "versions": [...]}, "detail": {"active", "versions", "basedOnPlan"}}`.
To get the picture of a cell: `cells/<gx>_<gy>/detail-<active>.png` if `detail.active`, else `plan-<active>.png`; none = empty. A cell is `empty`
(no active layer), `planned`, `generated` (detail from a zone run) or `imported`. `basedOnPlan` differs from `plan.active` = the plan was redone after the
detail (stale). World position of a cell: `x = gx * 8800`, `y = gy * 8800` (top-left corner, y down).

Pictures are big (a 2880 run is about 23 MB with its reference, mask and answer) and not committed. To commit a finished world, `git add -f` the
`world.json`, `cells/` and the `runs/*/run.json` + `prompt.txt` of it (the 1440 px squares are about 2 MB each), not the `ref.png` / `out.png` files.

`python tools/world-map/server.py import --world ID --cell -1,-1 --span 2x2 --image FILE` stores an existing picture as imported squares (for example a clean
top-down render of Hearthfield as the 2x2 block -1..0; `hearthfield.render.png` is a debug render with overlays and is not suitable). Imported squares count as known
detail for the neighbours' collages.

## Level design of a square

The level-designer (the project's agent, `.claude/agents/level-designer.md`, with the map-agent toolkit) makes the **map** of a zone square: roads, buildings, forests,
water, relief. The tool prepares the job and collects the result; it never starts the agent and never publishes anything.

1. **Send to level designer** (panel "Level design of the selected square"). The tool creates ONE temporary map-agent map for the 3x3 block around the square
   (`init wm_<world>_<x>_<y>_<run> --territory rect:26400x26400@<block centre>`, so every coordinate is an absolute world unit and the square is the middle ninth), applies
   a ground wash (the mean colour of the known pictures) and the one Spawn the map needs, and **replays the source batch of every neighbour that already has a
   design** into it (only the batch header's `map` is rewritten; a neighbour whose tags / names do not start with its cell prefix gets a warning). It writes the package
   `designs/<x>_<y>/<run>/`: `brief.md` (rules of the job, geometry, the neighbour table, naming prefix `x1y0` / `xm1y0`, the world brief and style, what done looks like),
   `refs/centre.png` (the generated picture of the square) and `refs/context-3x3.png` (the block, designed squares by their render), `context.json`, `neighbours/`.
   The page shows the line to paste into a Claude session ("Use the level-designer agent. Its brief is ..."); you or Claude start the designer on it **in the checkout this tool runs from** (the map is created in that checkout's `tools/map-agent/work`, or in `MAP_AGENT_ROOT`).
2. The designer applies ONE batch for the centre to the map and saves it at `designs/<x>_<y>/<run>/source/centre.json` (the brief says where), plus `report.md`.
3. **Collect result**: `validate --strict`, `compile`, `bake` (a Godot window opens; about 4 minutes for a 3x3 map, run in a background thread, the page shows the step), then the
   middle square is cut out of the bake tiles (`mapdesign.stitch`: the finest level whose cut is at most 4500 px, scaled to at most 2200 px; no vignette, so squares join)
   and becomes the **design layer** of the cell (`cells/<x>_<y>/design-<run>.png`, versions like the other layers). "Show: design layer" displays it on the map; a dot in the
   corner of a square means a design exists (a ring: one is waiting for the designer).

Stored per square and run in `designs/<x>_<y>/<run>/`: `source/` (the designer's `centre.json` = what replays into a neighbour's context, plus the work copy's `map.json` and
`territory.json`), `compiled/` (`block3x3.client.json` and `block3x3.server.geojson`: the compile of the WHOLE 3x3 block at that time, neighbours included), `brief.md`,
`report.md`, `run.json`. The cut picture is the layer file. The bake itself (about 70 MB) stays in the map-agent work copy (`tools/map-agent/work/<mapId>/`, git-ignored).
A clean one-square compile is not made yet (idea: `init` a one-square map and apply the same batch with header `"territory": "clip"`).

Limits: the 1500 obstacle / 250 vertex numbers of map-agent are only WARNINGS about the live client's cost, and these maps are baked into pictures, so the brief
tells the designer to ignore them. Real limits: at most 16 distinct ground materials per map (the client's ground layers; shared by the 9 squares), 0 validation errors. There is
no merge op in map-agent, so replay + the prefix rule is how squares are linked; compile / validate / bake always cover the whole 3x3 (more content = a longer replay and bake).

## Quality: what the first session (7 paid calls, about $0.17 plus two experiments) showed

Pictures: `.claude/temp/world-map/smoke/smoke1/` of the author's checkout (a plan, one extension of 36 squares, four zone squares).

* **Good:** the plan is a convincing world (mountains, rivers to a sea, walled towns, roads) in one coherent painterly style; **extend** keeps the
  painted part and continues rivers, coasts and roads naturally; **zone** squares keep the style and the layout of the plan and add readable
  detail (houses, fences, fields, bridges); all calls worked first time, no moderation trouble.
* **Seams are the weak point.** Without a mask the model also repaints the neighbours, and the cut-out centre did not meet the stored neighbour: border step 4.1x
  the normal step between neighbouring pixels (a road and a river visibly jump). With the mask (only the centre is repainted) 2.4x-2.7x, and the roads / rivers
  that cross the border mostly continue. Still visible: a field strip against a river bank, a river that ends at a corner, one border at 4.5x (a square made at 2048 px
  next to one made at 1408). A 40 px overscan of the mask hole was not better (3.3x, one sample). The numbers are the seam marks of the page (ratio of the
  step across the border to the step inside the squares: about 1 is seamless).
* **Style / content drift:** every zone square invented a village with a church (the zone prompt asks for "full detail" and the model likes settlements); three
  neighbouring squares had the same kind of manor and church. The scale of houses and trees varies a little between calls. The picture is oblique (3/4 view
  with perspective: mountains and towers lean), not strictly top-down; the game look (strict top-down parchment) will need another pass anyway.
* **Resolution:** (measured with the earlier full 3x3 crop) a square was 960 px for 8800 units; with half neighbours at 2880 it is 1440 px (6.1 units per pixel): enough to read roads, rivers, fields, building clusters and forest edges, not single props.
* The plan picture is also the content source of a square (its crop is the centre of the collage): what the plan says (forest, lake) is followed loosely.

## Ideas for later

* Seam repair: blend a 10-20 % overlap strip between two squares instead of cutting hard; or generate with an overscan and keep the overlap for blending.
* Per-square notes ("forest with a hunters' camp, river from the north") fed into the zone prompt, so the model stops inventing a village everywhere; a list of
  required exits (road at the east edge, y = ...) built from the neighbours' edge pixels.
* Several candidates per square (n = 3 calls, pick one) once the owner agrees to the spend; an automatic pick by the seam ratio.
* A top-down render pass (the model is told "orthographic, no perspective"; the quality of that is not yet measured), and an upscale pass for the detail layer.
* Hearthfield as imported squares (a clean render from the map-agent) so the world plan is generated around it.
* Reading `world.json` from the level-designer / map-agent: a `map-agent` brief per square from its picture, edge-compatibility checks between squares.

Code: `core.py` (store, collage, mask, prompts, prepare / send, seams, import), `server.py` (HTTP, 8 endpoints), `static/` (the page), `tests/`.
It imports the art pipeline's `OpenAIEditGenerator` (retry, key scrubbing; `GenRequest` got an optional `mask`) and `Budget`.
