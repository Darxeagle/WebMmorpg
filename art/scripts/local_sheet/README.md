# local_sheet: the project's character generator (local, no OpenAI)

Owner's decision 2026-11-03: character sprite sheets are made by Claude in a session with a LOCAL image-edit model in ComfyUI; `sprite_pipeline forge` (the OpenAI tool) is not
part of the game's pipeline. No key, no cost per call, nothing leaves the machine.

```text
archetype sheet on cyan + a short prompt
  -> qwen_sheet.py        a 2x2 sheet: idle, step, windup, strike, facing right        (ComfyUI, Qwen-Image-Edit 2511, 35-45 s)
  -> sprite_pipeline ingest --balance    cut, one common scale, feet line, pivot -> work/<id>/E.png + E.json
  -> sheet_fx.py          bake two layers: body (black glow + outline + sprite) and a white glow mask
  -> bake_variant.py      ONE variant to files: colours, scale, then outline + glows at that size, record with the real-life height
  -> sprite_look.py       contact sheet of several variants (preview; the client does the real thing)
```

Run everything from `art/scripts`. Tests: `python -B -m unittest discover -s local_sheet/tests`.

## 1. Generate the sheet (`qwen_sheet.py`)

```bash
python -B local_sheet/qwen_sheet.py --archetype human_warrior --character "a stocky dwarf guard in a rust-red tabard, ..." --out <dir> --tag dwarf --seeds 1 2 3
python -B local_sheet/qwen_sheet.py --blank --prompt-file rat.txt --out <dir> --tag rat --seeds 1 2 3     # a creature: a blank cyan sheet, the whole prompt in a file
python -B local_sheet/qwen_sheet.py ... --dry-run                                                        # prints the prompt, calls nothing
```

* ComfyUI must run on `COMFY_URL` (default `http://127.0.0.1:8188`; start command and pitfalls: `.claude/design/ground-art/reports/03_art_generation.md` section 1.1). Models (the file names are in the script):
  `qwen-image-edit-2511-Q4_K_S.gguf` (needs the ComfyUI-GGUF node pack), the 4-step Lightning LoRA, `qwen_2.5_vl_7b_fp8_scaled`, `qwen_image_vae`. About 9.6 GB of VRAM on the RTX 3080 (10 GB): stop other GPU work first.
* The output has the size of the reference: keep the reference at **1024 px**. At 1408 the figures grow, poses drift and the archetype's man leaks into the cells.
* One call = one sheet; the owner picks from a contact sheet of several seeds (`art/scripts/contact_sheet.py`). Seeds 1-3 of a character are a normal batch (about two minutes).
* Non-humanoids work: a blank cyan reference and a prompt that names the animal, its four poses and "NOT a humanoid" gave three clean rats.
* What does not work (tried 2026-10-31 .. 2026-11-03): OmniGen2 (the model is unusable here); a per-pose fallback (idle cell + archetype cell as two inputs: it copies the archetype's face and armour);
  20 steps without Lightning (250 s, not better); Flux 2 Klein 4B as a second pass (SD 1.5 img2img too): the shapes stay but the style moves only moderately and the colours fade, or at a high denoise the poses and colours drift;
  a second picture as a style example (its content leaks into the sheet). Klein 4B as the FIRST generator gives the best ink-wash look but loses pose faithfulness (a rat faces left, a stray fragment appears).
* **Style gap, open:** the 4-step Qwen draws a clean cartoon line, not the ink wash of `art/CLAUDE.md`; the style words barely steer it. The owner accepted the Qwen sheets as they are (dwarf, human warrior, rat) with the code-made look below. No ready-made ink LoRA for Klein 4B exists; the owner does not want to train one.

## 2. Cut it (`ingest`)

```bash
python -B -m sprite_pipeline --sprites-root <root> ingest <dir>/dwarf_s1.png --id <lowercase_id> --balance
```

* The id is lowercase (`^[a-z][a-z0-9_]{2,40}$`). `--sprites-root` is a global flag before the command.
* Wide animals grow the cell (the rat: 768x672 -> 1056x768 master px) and `ingest` warns (cell grown, strike touching the sheet edge, windup 1.43x the idle height: a warning above 1.3x). Whether `assemble` / `export` / `validate` accept such a cell is NOT verified.

## 3. The look: outline and glows (`sheet_fx.py`)

Nothing here is generated. Rules (owner's decisions 2026-10-25 and 2026-11-03):

* The outline is ONE colour for every character (`sheet_fx.OUTLINE`, black), 1 game px wide, and no grade ever touches it.
* Black glow: gaussian sigma 1.6 game px, gain 4.0. Soft wide glow: sigma 5, gain 2.6, baked SEPARATELY as a white mask; its colour is applied by code afterwards (`tint` / `compose`) and can change at any time.
  The colour of the wide glow is not part of the data of the art.
* Outline and glows are made AFTER the scale (the monster's draw scale), per size, so their width in game px is the same for a cub and a giant; the colour grade comes BEFORE.
* They are built from the body only (an opening drops whiskers and hair strands), otherwise the dilation merges them into a black wedge.
* Master resolution, k = 6 master px per game px; every cell grows by 120 master px on each side for the glow.

## 4. Variants of one set (`bake_variant.py`, `sprite_look.py`)

Data model (owner's decision 2026-10-26): ONE generated set is a shared source; a monster's data holds the set plus `Scale`, `Brightness`, `Contrast`, `Hue`; a new colour or size is a data edit, never a new generation
(clientJS `world/spriteLook.js` is the real implementation; `sprite_look.py` ports the grading maths for previews).

```bash
python -B local_sheet/bake_variant.py <work>/E.png --name rat_giant --scale 1.7 --brightness 0.7 --contrast 1.4 --hue 0 --set-height-m 0.2 --out <dir> [--preview --preview-glow 255,70,50]
```

`bake_variant.py` writes `<name>_body.png` (black glow + outline + sprite), `<name>_glow.png` (the white glow mask) and `<name>.json` (source file and sha, the look numbers, the variant's real height =
set height x scale, k, pad, cell size and pivot of the baked sheets, the fx numbers). The glow colour is never in the record: code tints the mask.

Order for a variant: grade the colours, scale the figure, then outline and glows at that size. **Brightness and contrast are weakened on dark pixels** (owner's decision 2026-11-03): 100 % at a mean pixel
colour of 128 (of 255) and above, falling linearly to 0 % at 0, so the black ink line stays black; the hue is not weakened. The clientJS `spriteLook.js` does not have this yet (`--no-protect-dark` gives its behaviour).

```bash
python -B local_sheet/sprite_look.py <work>/E.png <work>/E.json out.png --height-m 0.2 --look "cub:0.6,1.15,0.9,0" --look "giant:1.7,0.7,1.4,0" --glow-colour "giant=255,70,50"
```

**Height (рост).** The source set also gets a speculative real-life height (metres), decided by Claude when the set is made (the rat set: 0.2 m); a variant's real height is the set's height times its `Scale`.
It is not drawn size and is not stored anywhere yet (no field in the data): state it for every new source set.
