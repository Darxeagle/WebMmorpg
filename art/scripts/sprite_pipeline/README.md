# sprite_pipeline

Offline pipeline for animated character sprite sets. **A character is ONE row of four animation frames facing RIGHT** (`idle`, `walk`, `windup`, `strike`) and the client mirrors it for left (`face.stored ["E"]`,
`face.mirror {"W": "E"}`): the owner's decision of 2026-10-25, which replaced the 4-way sets (S, E, N drawn) of 2026-10-20. No front, back or side views are made any more. A new character is drawn from an
**ARCHETYPE**: one of 9 reference sheets (human | elf | orc x warrior | ranger | mage) that gives the shape, the pose staging and the size, plus a short brief. Raw generations -> a game-ready MASTER atlas ->
the shipped atlas + `set.json`, with a validator and contact sheets so that Claude can review a set without playing it. Python 3.13, stdlib `unittest`, PIL + numpy + scipy + requests only.
The contract with the client is the set format 1: its rules R1-R10 are listed below ("The format rules R1-R10"; rows 1..8 are still legal, a character just has one), the client side is `clientGodot/docs/sprites.md`,
and `setformat.py` is the one place in Python that knows it.

Run everything from `art/scripts`:

```bash
cd art/scripts
python -B -m sprite_pipeline --help           # commands
python -B -m unittest discover -s sprite_pipeline/tests      # the unit tests: about a minute, no network, no key (a FAKE OpenAI, tests/fake_openai.py)
```

## Make a character: forge, choose, adopt

```bash
python -B -m sprite_pipeline archetypes                      # the nine archetypes: summary, best for, not for (full words: art/sprites/archetypes.json)

python -B -m sprite_pipeline forge --id thorn_guard --archetype human_warrior --dry-run \
    --character "a stocky dwarf guard in a green tabard, a round iron helm, a long grey beard and a heavy warhammer gripped in both hands" \
    --weapon-kind warhammer --palette "tabard=#2f6b3a,steel=#9aa4b0" [--style "soft hand-painted gouache, no outlines"]
                                                              # prints the prompt, the one reference picture, the cost and the budget verdict; calls nothing, reads no key, writes nothing
python -B -m sprite_pipeline forge --id thorn_guard --archetype human_warrior --character "..." ...    # the same without --dry-run: 1 candidate (--candidates N for more), about $0.03 at quality low
#   -> art/sprites/raw/thorn_guard/sheet_c1..c3.png        every raw result, response, prompt and reference, one ledger line each
#   -> art/sprites/work/thorn_guard/forge/c1..c3/E.png     each candidate keyed, split, put on ONE scale and one feet line (the same as `ingest`)
#   -> art/sprites/work/thorn_guard/forge/contact.png      ALL candidates, one numbered row each: the sheet the owner chooses from (publish it as the Artifact gallery of art/CLAUDE.md "Reviews")
#   -> art/sprites/work/thorn_guard/forge/summary.json     per candidate: ingest warnings, the QA verdict and rank when --qa was used
python -B -m sprite_pipeline adopt --id thorn_guard --candidate 2 [--bundle-to clientGodot/assets/player/thorn_guard]
#   the owner's pick -> assemble (one row E, W mirrored, the hop and rock of the Warlord) -> export -> validate
```

What `forge` does, in order: brief (a file `briefs/<id>.json`, or `--character` makes it; the flags `--archetype --style --weapon-kind --palette` lay over it and the brief records the archetype id) -> the prompt
(`prompts.sheet_prompt`, the Hero Forge template of RpgGodot adapted: a 2x2 sheet idle / walk / windup / strike, facing right, a flat key colour, the same scale, feet on one line, every item held by a hand) with the
archetype's sheet flattened on the key colour as the ONLY reference picture and its words in the prompt ("follow how it stands, steps, winds up and strikes ... do NOT copy its face, hair, clothes, colours or weapon") ->
`--candidates` N (default 1, max 8) drawn in parallel behind the budget guard -> `ingest` of each -> the contact sheet. `adopt --candidate N` then makes `work/<id>/E.png` of that candidate and records where the art came
from in `set.json` (`meta.archetype`, `meta.source`: the archetype and its sheet, the candidate number, the brief, the style) and keeps the generation ledger and prompts next to the master (`masters/<id>/gen/`).

* **A four-legged creature (a wolf) has no archetype**: all nine are standing humanoids. `forge --id wolf --body quadruped --figure 44 --style "..." --character "..." --palette "..."` (brief `"body": "quadruped"`) draws the same 2x2 sheet from the
  words alone: no reference picture, so the call goes to `/v1/images/generations` (text only, same model and parameters, JSON body) instead of `/images/edits`; the prompt has its own quadruped layout (strict side profile, paws on the feet line,
  teeth and claws instead of a held weapon) and pose phrases (alert stand, prowl step, coiled crouch, leaping bite; the brief's `poses` still override). A `style` is required (there is no sheet to copy the look from). `--figure N` is the shipped idle
  height in px (default 72 = the Warlord; a wolf is lower). `adopt` works unchanged; `set.json` meta has no `archetype`. Quality `low` text-only calls cost about $0.011 each.
* **Style is a plain field.** `style` in the brief / `--style` says how the character is drawn; without it the sheet copies the look of its archetype sheet (`prompts.STYLE`: bold black outlines, cel shading, the
  Warlord's). There is no other default: the owner has not chosen a character style yet (2026-10-25).
* **Quality and money.** Quality `low`, `--budget-usd` (default $2 per id) caps the RUNNING TOTAL of `raw/<id>/log.jsonl`; a call that would exceed it is refused BEFORE it is made, parallel candidates reserve their estimate
  first. The cost estimate printed by `--dry-run` is what the guard uses; the ledger line gets the real cost from the response `usage`. Never regenerate a finished character or start a new paid batch without the owner's go.
* **Vision check (`--qa`, off unless asked, costs extra).** A vision model (`--qa-model`, default `gpt-5.5`, RpgGodot's) answers a strict questionnaire about each candidate (same character in all four cells, the poses read as
  a stand / a step / a wind-up / a strike, facing right, clean background, anatomy, one weapon, items held and not floating, same item in the same hand, face readable, no baked effects, style score, overall 0-10) against
  the archetype sheet; candidates with `overall >= --qa-min-score` (7) and no failed item pass, and the passing ones are ranked side by side in ONE more call. `--rounds N` (needs `--qa`, max 3) draws again, with the
  failed answers as text feedback in the prompt, while no candidate passes. The picks are shown on the contact sheet (QA score, `BEST`); the owner still chooses. The price of the vision model is not in this repo:
  every QA call is booked in the ledger at a GUESSED $0.05 (`qa.QA_CALL_USD`), and `--dry-run --qa` prints the worst case. Not ported from RpgGodot: the check of the cut-out sheet (`ingest` warns about clipped figures and key spill)
  and everything about icons, skills, balance.
* **Archetypes.** `art/sprites/archetypes.json`: nine entries (`human_warrior human_ranger human_mage elf_warrior elf_ranger elf_mage orc_warrior orc_ranger orc_mage`), each with `sheet`, `summary`, `build`, `look`, `weapon`,
  `fighting_style`, `poses` (what the sheet's four cells show), `reach`, `best_for`, `weapon_kinds`, `not_for`; the words are ported from RpgGodot `backend/hero_forge/references.json` (read-only). Pick the one whose `best_for`
  fits the new character's build and weapon (a long weapon: `human_warrior` / `orc_mage`; two small weapons: `human_ranger`; a caster who gestures: `human_mage`). The other 19 sheets in `sources/heroes` have no description
  and are not archetypes.

## Where things live

```
art/sprites/
  archetypes.json                                  the nine archetypes (tracked)
  sources/heroes/<name>_1.png + provenance.json    the 28 RpgGodot hero sheets (copy, tracked): E-facing 2x2 sheets; the 9 archetype sheets are among them
  briefs/<id>.json                                 the character brief (schema: brief.py; tests/fixtures/example_brief.json is a complete one)
  raw/<id>/        (git-ignored)                   every API result: <label>.png, <label>.response.json, prompts/<label>.txt, refs/<sha>.png, log.jsonl (the ledger, vision calls too)
  work/<id>/       (git-ignored)                   forge/ (candidates, contact.png, summary.json), E.png/E.json (the registered row), report_*.json, review/
  masters/<id>/    (meant to be tracked)           master.png + master.json (+ gen/log.jsonl and gen/prompts/ copied from raw/ at assemble)
shared/sprites/<id>/set.json + <id>.<sha8>.png     the shipped set (written by `export`; raw/ and work/ never reach git)
art/scripts/_archive/                              the retired 3D mannequin and OpenPose scaling of the 4-way sets (historical, not maintained)
```

`--sprites-root DIR` (before the command) moves `sources briefs raw work masters archetypes.json` somewhere else (the tests do that; a root without `archetypes.json` uses the repo's).

State of the checkout: `sources/`, `archetypes.json` and `shared/sprites/` (the shipped sets) are tracked; `briefs/` and `masters/` are created by the commands that write them. The 28 hero sheets are the owner's own art
(`provenance.json` records his statement of rights); a character drawn from one is derived in style. `import-heroes` once per checkout puts the sources in place (`--dry-run` lists the 28 files).

## The steps `forge` and `adopt` run, one by one (the lower-level commands)

1. **Brief.** Look at the archetypes, write `art/sprites/briefs/<id>.json` (schema in `brief.py`: `character` paragraph, `archetype`, optional `style`, `poses` phrases, `palette`, `weapon`, `pronoun`, `footwear`, `key_colour`).
2. **Dry run first.** `generate --id <id> --archetype <a> --candidates 3 --dry-run` (or `forge ... --dry-run`) prints the full prompt, the references (cut-outs are flattened on the key colour, big ones brought down to 1024 px), the
   key colour, the estimated cost per call and in total, and what the budget guard would say. It calls nothing, reads no key, writes nothing.
3. **Generate.** Key = env `OPENAI_API_KEY` (never printed, logged or written; every error text is scrubbed). Model `gpt-image-2.5-flare` (`/v1/images/edits`, references sent as `image[]`), size 1408x1408 (the size of a
   2x2 sheet of 704 px cells), quality `low`. Pitfall: 1408x1408 + `low` is the only size / quality pair that has been used and found to work in practice; other sizes and `medium` / `high` are untested here
   (`medium`'s cost estimate is a guess), so do not assume them. Cost: a real `low` call is about $0.03 (0.02-0.04 depending on the number of references; prices are the owner's: 5 / 8 / 30 USD per million text-in / image-in /
   image-out tokens, about 255 output tokens at `low`, about 2300 at `high`: roughly nine times the output cost). A PNG made by any other tool enters with `generate --external-file`.
   `generate` is the same call for one sheet without the ingest and the contact sheet; `--ref` / `--ref-note` give other references than an archetype (an existing character's cell, say), `--grid 3x2` six cells.
4. **Ingest.** `ingest <raw.png> --id <id>` (key -> silhouette split -> ONE scale -> feet line -> pivot; warnings are printed and stored in `work/<id>/E.json`). The default direction is `E` and the grid `2x2`
   (`idle walk windup strike`). An already cut-out sheet (the RpgGodot hero sheets: `ingest art/sprites/sources/heroes/human_warrior_1.png --id warlord`) uses its own alpha.
5. **Assemble.** `assemble --id <id>` -> `masters/<id>/master.png` + `master.json` (k = 6: cell [768, 672], figure 432 px, pivot [384, 624], scale 1/6): one stored row E, W mirrored from it, the clips `idle`, `walk`
   (ONE drawn frame: the client adds the hop and the rock, `--motion walk_bob_px=3,walk_sway_deg=5`), `attack` (windup, strike); validates the master. `--source TEXT --archetype ID` record the origin in `meta`.
6. **Review + validate.** `validate <id>` writes `work/<id>/report_master.json`; `review <id>` writes C1, C3..C6 (below) for the eyes pass; `review <id> --gif` the animated walk, attack and idle.
7. **Export.** `export --id <id> [--bundle-to clientGodot/assets/player/<id>]` -> `shared/sprites/<id>/set.json` + the content-hashed atlas (cell [128, 112], pivot [64, 104], 72 px figure) and validates the shipped set
   (exit 1 on errors). `--prune` removes older hashes of the same set.

A sheet the generator drew with a long lunge grows the cell (see "Registration rules"); `ingest --balance` (`forge --balance`) keeps it narrower. Converting an existing 2x2 hero sheet needs no API call:
`ingest art/sprites/sources/heroes/<name>_1.png --id <id>` then `assemble`, `export` (on Git Bash set `MSYS_NO_PATHCONV=1`: `--poses` values with a `/` are turned into Windows paths otherwise).

**More than the four frames (kept, unused).** The pipeline can still build a set with a multi-frame walk or with several rows: `generate --grid 3x2 --poses idle,contact_a,passing_a,contact_b,passing_b,idle_b --label-prefix walk`
draws a walk sheet, `ingest --sheet walk` registers it as `work/<id>/<DIR>.walk.png`, and `assemble --directions ... --mirror ... --poses` takes a pose spec: `pose` = from the main sheet, `pose=walk` = from the walk sheet,
`DIR:pose=sheet` = one direction only, `pose=walk/other` = column `pose` cut from the cell `other`, a source may end in `@flip` (mirrored about the pivot). With the four walk poses `default_clips` makes `walk` = contact_a,
passing_a, contact_b, passing_b (`--clips FILE` overrides any clip by name). The owner rejected AI-drawn multi-frame walks twice, so none of this is used for characters; the tests keep it working.

**Preview GIFs** (`review <set> --gif [--clip walk] [--direction E|W] [--mag 4] [--rate 1.0]`): GIFs of the walk, the attack and the idle (or of `--clip`) of E (`--direction W` is the client's mirror) at the in-game size x`--mag` on a
neutral background (`walk_E.gif`, `attack_E.gif`, `idle_E.gif`), simulating what the client does: the frames at fps x rate (`ActorAnimator`; the two-frame attack runs at a quarter of its fps so that both frames are seen), the walking hop (two
per cycle, `motion.walk_bob_px`) and the rock (one swing per cycle about the feet, `motion.walk_sway_deg`), both snapped like the client, a ground line with ticks scrolling at `ref_speed` against the walking direction (a foot
that slides on the ground drifts against the ticks), looping, 20 ms per GIF frame, one palette. The C7 strip of the walk (the same frames as PNGs) is written next to them for a reviewer who cannot watch a GIF.

`assemble --motion walk_bob_px=2,walk_sway_deg=3` sets the set's `motion` (merged over `idle_bob_px 1.0, idle_bob_hz 0.7, walk_bob_px 3.0`). The brief may carry `"pronoun": "she"` and `"footwear": "sandals"`
(the template text speaks of the character and of what is on the feet with them).

## Registration rules (register.py)

ONE scale per direction sheet from the idle figure (head top to feet by HeroSpriteSet's rule, measured on the scaled figure, so the validator sees exactly `figure_height`), the same factor for every
pose. Feet of every pose on pivot.y. pivot.x = cell.x / 2 with the idle torso centre on it; other poses are placed by torso centre with a per-pose offset (default 0; `--pose-offset strike=0.03`,
bounded by 0.15 x figure height; `--balance` centres a long lunge's silhouette on the pivot within that bound). RpgGodot's rear-foot rule is NOT used (the torso-centre rule below is kept for every pose).
The figure is never shrunk to fit: when a pose reaches beyond the cell the CELL GROWS (symmetric around the pivot, upwards, in steps that keep the shipped cell a multiple of 16) and the growth is
a printed warning. >= 6 shipped px of transparent border are kept (the validator demands >= 4). `assemble` re-pads directions of different cell size around the pivot, and (a set with more than one row) equalises directions:
every direction's idle is `figure_height` tall, and `meta.registration.<D>.correction` says how far each direction's drawn size was from the median. A one-row character has a correction of 1.

## What the code validates, and what only eyes can

`validate` = `setformat.validate_set` / `validate_files` (the rule list R1-R10 of the format document plus a few advisories and file checks) + the pixel checks below. It prints and stores NUMBERS; thresholds marked
"cal." come from report 02 (28 RpgGodot sheets) and 06 (Trial A); the others are guesses and only ever produce warnings (they are listed in `report.thresholds` with `calibrated: false`).

| code | check | threshold |
|---|---|---|
| R1-R10 | the error rules of the set format (listed below), exactly that list and nothing else; an error's code is its rule id and its message starts with it: `R4: pivot.x must be cell.x / 2 = 64.0 (got 60): ...` | exact |
| F02 F05 F21 F24 F29 | advisories (warnings; the client accepts such a set): unknown top-level key, master scale not 1/k, sheet side above the preferred 1024, unknown clip name, a skill that names a clip the set lacks | warning |
| F40-F44 | the atlas files a set names: missing, content-hashed `<id>.<sha8>.png` name (shipped sets; the client does not check it, so it is not an R rule), sha8 of the bytes, decodes, size = set.json, RGBA | exact |
| V01 | empty cell, atlas size | exact |
| V02 | clear border (alpha > 8) | error < 4 px, warn < 6 px (format rule) |
| V03 | feet row vs pivot.y | error > 3 px (cal.), warn > 1.5 px |
| V04 | idle height vs the set median; pose height vs its own idle; the registration correction of a master | warn 5%, error 8% (cal.); windup/strike 0.78-1.05, step 0.88-1.04 (cal.), other poses 0.70-1.10 (uncal.) |
| V05 | solid area of a pose across directions (more than one row only) | warn outside 0.6-1.6 of the median (uncal.) |
| V06 | idle torso centre vs pivot.x; torso shift of a pose vs idle | error > 6 px (cal.), warn > 3 px; pose shift warn > 0.15 x figure height (uncal.) |
| V09 | key-coloured pixels left; soft-edge / solid ratio (master resolution only) | 150 per cell at master resolution (RpgGodot rule); ratio warn > 0.2 (cal.) |
| V10 | separate parts (floating item), tiny islands, enclosed holes | parts > 1, holes > 11 (cal.), any island: warnings |
| V11 | palette (Hellinger on 8x8x8 Lab) pose vs idle of the same direction; idle vs the median over directions (more than one row only) | warn 0.32 / error 0.46 (cal., error at master resolution only); 0.40 is an uncal. warning |
| V13 | outline weight (dark px in the 3 px edge band) vs the set median (master resolution only) | warn > 0.15 apart (cal.) |
| V19 | two directions with the same idle picture (IoU > 0.97 and colour diff < 8) = a repeated view (more than one row only); two poses with an identical silhouette | error / warning |
| V20 | RGB under alpha 0 not bled from the figure | warning |
| F11 | the pick rectangle covers the idle silhouettes | warning |

### The format rules R1-R10 (setformat.py) and the shared cases

`setformat.validate_set(data, kind)` enforces EXACTLY the list R1-R10 below (this list is the rule text); the GDScript `SpriteSetDef` enforces the same list with the same constants, and both run
`tests/fixtures/set_cases.json` (below). R1 `format` is 1 and `id` matches `^[a-z][a-z0-9_]{2,40}$` (matched as a whole string) - R2 `scale` > 0 - R3 `cell` = two integers > 0, multiples of 16 - R4 `pivot` = two
integers, `x == cell.x / 2`, `0 <= y < cell.y` - R5 `pick` = four numbers, `w, h > 0`, `y == 0`, `x == -w / 2` (exact) - R6 `face.stored` non-empty, distinct compass names, `face.mirror` maps a name that
is NOT stored to a stored name - R7 `sheets` non-empty, `file` without `/ \ ..`, `size == [len(poses) * cell.x, len(stored) * cell.y]` with both sides <= 2048, `poses` non-empty strings unique across the set -
R8 `clips` has `idle`, each clip: non-empty `frames` of known poses, `fps` > 0, boolean `loop`, optional integer `strike` index and `ref_speed` > 0 - R9 optional `plate_height` / `footprint` > 0, `skills` /
`motion` (EVERY value a number >= 0) / `meta` shapes - R10 no `null` anywhere. A missing required field is an error of the rule that covers it. Two deliberate points: R10 is the one rule the client never
sees (it strips nulls before it validates), so the Python validator reports a null as one R10 error and judges everything else on the document WITHOUT its nulls; and a MASTER (`kind='master'`) is held to the
same list except the 2048 px sheet limit of R7 (a master is k x the resolution and the client never loads one). The content-hashed atlas name is checked with the files (F41), not as a rule.

**`tests/fixtures/set_cases.json`** is the contract test both validators share: a JSON list of `{"name", "rule", "mutate": [{"op", "path", "value"}], "valid"}`, each applied to a deep copy of
`tests/fixtures/sprite_set_fixture/set.json`. `set` replaces the value at `path` (object keys and array indexes; an array index must exist, a missing object key is added), `delete` removes the key / element.
An invalid case must be rejected with an error whose message starts with `"<rule>: "`; a valid one must have no errors (warnings are not looked at). `rule` of a valid case is the rule whose boundary it probes.
More than 200 cases: every rule R1-R9 has at least 7 failing ones, R10 (the `"python_only": true` ones) 13, and about a quarter are valid cases that probe the boundaries (optional fields removed, 8 stored
directions without mirror, two sheets, integral floats ...). Cases are single faults (with the compensating mutations where one
field depends on another, e.g. a new `cell` also moves `pivot.x` and the sheet `size`), contain only plain JSON values, and never depend on the atlas file or its hash. A new rule or a changed constant =
a new or changed case here AND in the client; `tests/test_set_cases.py` runs them in Python, the Godot suite reads the file through the repo-relative path.

Not checked by code, always by eye on the contact sheets: that the figure faces RIGHT in every pose, whether a face is visible as specified, handedness and which hand holds what, held-not-floating props, limb count and hands,
weapon design identical across cells, whether a pose reads as walk / wind-up / strike (a lunge that reaches far beyond the feet), line weight and shading style equal to the archetype sheet (or to the brief's `style`), mirror
validity (flipping swaps pouch side, bandolier direction, which hand is high: look at C1's flipped W row), baked effects (sparks, light beams), colour drift that the histogram cannot see (a small badge), cloth / hair plausibility,
and that the new character is not a copy of its archetype (`forge --qa` asks a vision model about most of this; the owner decides).

Contact sheets (`review`, PNG <= 1500 px on the long edge, grey background, `work/<id>/review/<kind>/`):
C1 set sheet (the compass rows the set can draw: E and W flipped, x poses, yellow feet line, cyan pivot cross, mirrored rows outlined orange) - C3 one direction: reference | every pose (`--direction D --reference PNG`) - C4 every cell at
its in-game size magnified 3x nearest - C5 onion skin (all poses overlaid, idle on top) - C6 dominant colours - C7 (`--clip walk`) the frames of a clip in order, in-game size magnified. `forge` writes its own contact sheet of the
candidates (`review.contact_sheet`).

## Tests and fixtures

`python -B -m unittest discover -s sprite_pipeline/tests` (from `art/scripts`): synthetic raw sheets (coloured figures on a flat key, one lunge crossing a cell border, touching figures), keyer, split
(2x2, 3x2, 4x2, touching), registration (one scale, feet line, pivot, growth, bounds), assemble / export round trip (sizes, pivot.x = cell.x/2, hash name, bleed, determinism), every rule of the set
format with a failing case, every validator code with an injected defect, budget guard, mock generator (retry, 429 hint, refusal, key masking, no network: `helpers.py` makes any socket access fail and the
tests patch `requests.post`), prompt snapshots (`UPDATE_SNAPSHOTS=1` rewrites them after an intended change), the command line, and an end-to-end ingest -> assemble -> export -> validate -> review.
`tests/fixtures/sprite_set_fixture/` (`set.json` + hashed atlas, 89 KB) is a synthetic five-row set made by the pipeline for the client's contract test (the format still allows rows 1..8); `python -B sprite_pipeline/tests/make_fixture.py`
regenerates it (torso colour = direction, nose triangle = facing, dots = pose index + 1). It is the one copy: the Godot suite reads it (and `set_cases.json`) from here. The brief the tests use is
`tests/fixtures/example_brief.json` (a complete brief with an archetype; it replaces the old `art/sprites/briefs/example.json`, which was deleted and made 44 tests fail); `helpers.run` is the one CLI runner.
`tests/fake_openai.py` is the FAKE OpenAI of the forge tests (`test_forge.py`, `test_qa.py`): it replaces `requests.post`, answers `/images/edits` with synthetic sheets and `/chat/completions` with scripted vision verdicts,
records every call (prompt, number of references, key present), and `helpers.py` makes any real socket access fail: no test spends money or needs a key.

## Reuse and what is not reused

Copied with attribution comments from RpgGodot (read-only source): `keyer.cut_key / key_channels / pick_key`, `split.split_figures` (from `split_poses`), `metrics.measure` (HeroSpriteSet's rule),
the report structure, the OpenAI retry / backoff / key masking. From the Hero Forge (`backend/hero_forge/visuals.py`, `tools/sheet_gen/gen_sheet.py`): the sheet prompt template and the key-coloured reference (`prompts.sheet_prompt`),
the nine archetype descriptions (`archetypes.json`, from `references.json`), the vision questionnaire, the pass rule, the feedback text and the side-by-side ranking (`qa.py`), the candidates-and-rounds loop (`forge.py`).
From the Trial A scripts: `lab_hist` / Hellinger and the contact-sheet ideas.
`generators/openai_edit.py` imports `API_BASE` from `art/scripts/gen_gptimage.py` and nothing else: that script keeps its HTTP call inside `main()` (no importable function, no retry, no usage, no key
masking) and must not be refactored here. `art/scripts/make_clean72.py` is deliberately not used (it trims and scales each sprite separately, which would destroy the common scale and pivot).

## Known limits

Silhouette split cannot separate figures that really overlap: it cuts along the grid lines and says so (look at the contact sheet). `cut_key` turns pixels close to the key colour into soft edge: a pink
or purple costume part loses colour on a magenta key (pick the key with `brief_key`). Pose offsets are not auto-derived per direction beyond `--balance`. The shipped size of the atlas (about 100 KB per
30 cells for flat art) is dominated by the RGB bleed in the transparent area (required by the format). Web memory / decode time is not measured here.
