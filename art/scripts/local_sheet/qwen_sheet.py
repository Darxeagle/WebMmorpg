"""Local character sheet: one reference sheet on a cyan key + a short prompt -> a 2x2 sheet (idle, step, windup, strike), drawn by Qwen-Image-Edit 2511 in ComfyUI.

This is the project's character generator (owner's decision 2026-11-03): no OpenAI, no key, no cost; Claude runs it in a session. `sprite_pipeline forge` is not used.
Needs ComfyUI on COMFY_URL (default http://127.0.0.1:8188) with these files (see README.md for where they come from):
  diffusion_models / unet_gguf  qwen-image-edit-2511-Q4_K_S.gguf  (custom node ComfyUI-GGUF: UnetLoaderGGUF)
  loras                         Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors
  text_encoders                 qwen_2.5_vl_7b_fp8_scaled.safetensors
  vae                           qwen_image_vae.safetensors
4 steps, cfg 1, euler / simple; 35-45 s per sheet and about 9.6 GB of VRAM on an RTX 3080 10 GB. The output has the size of the reference: keep it at 1024 px
(at 1408 the figures grow, the poses drift and the archetype's man leaks into the cells).

  python -B local_sheet/qwen_sheet.py --archetype human_warrior --character "a stocky dwarf guard ..." --out DIR --tag dwarf --seeds 1 2 3
  python -B local_sheet/qwen_sheet.py --blank --prompt-file rat.txt --out DIR --tag rat      (a creature with no archetype: a blank cyan sheet as the reference)
Then `python -B -m sprite_pipeline --sprites-root ROOT ingest DIR/dwarf_s1.png --id <id> --balance` cuts it (see README.md).
"""
import argparse
import json
import sys
import time
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
REPO = SCRIPTS.parent.parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
import comfy_lib  # noqa: E402

UNET = 'qwen-image-edit-2511-Q4_K_S.gguf'
LIGHTNING = 'Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors'
CLIP = 'qwen_2.5_vl_7b_fp8_scaled.safetensors'
VAE = 'qwen_image_vae.safetensors'
KEY = (0, 255, 255)          # the cyan key the ingest cuts; it must not appear on the character
REF_SIZE = 1024

STYLE = ('Art style, very important: an old hand-inked illustration with a clearly visible MEDIUM-weight dark sepia-brown ink outline of uneven pen thickness and short ink hatching lines in '
         'the folds, filled with soft watercolour washes with visible paper-white highlights and slightly uneven pigment, muted earthy colours; NOT a clean digital cartoon, NOT cel shading, '
         'NOT smooth gradients.')
# NOTE: a 4-step Lightning model barely follows the style words (the result is a clean cartoon line); the look is finished by sheet_fx.py. Kept because it does no harm.


def sheet_prompt(character):
    """The edit prompt for an archetype sheet: the same four poses in the same cells, a new character, a flat cyan background."""
    return ('Redraw this 2x2 character sheet as a hand-inked watercolour illustration, with a completely NEW character, keeping the same four poses in the same cells (stand, step, wind-up, strike), '
            'the same figure size, the same positions, and the flat cyan background. %s The new character: %s. Replace the original figure completely: new face, hair, clothes, colours and weapon. '
            'It is the SAME character with the SAME weapon in all four cells, always facing right, one figure per cell, feet on the same line. Background: one flat solid pure cyan (#00FFFF), '
            'no gradient, no shadow, no text, no effects; cyan must not appear on the character.' % (STYLE, character))


def reference_png(archetype, blank, out_path):
    """Write the reference picture (<= 1024 px, cut-outs flattened on the cyan key) and return its path."""
    if blank:
        Image.new('RGB', (REF_SIZE, REF_SIZE), KEY).save(out_path)
        return out_path
    table = json.loads((REPO / 'art' / 'sprites' / 'archetypes.json').read_text(encoding='utf-8'))['archetypes']
    entry = next((e for e in table if e['id'] == archetype), None)
    if entry is None:
        raise SystemExit('unknown archetype %r; known: %s' % (archetype, ', '.join(e['id'] for e in table)))
    img = Image.open(REPO / 'art' / 'sprites' / 'sources' / 'heroes' / entry['sheet']).convert('RGBA')
    flat = Image.new('RGB', img.size, KEY)
    flat.paste(img, mask=img.getchannel('A'))
    if max(flat.size) > REF_SIZE:
        s = REF_SIZE / max(flat.size)
        flat = flat.resize((round(flat.width * s), round(flat.height * s)), Image.LANCZOS)
    flat.save(out_path)
    return out_path


def workflow(image_name, prompt, seed, steps=4, cfg=1.0, lora=1.0):
    """The ComfyUI API graph: GGUF UNet + Lightning LoRA -> AuraFlow shift 3.1 -> CFGNorm; the reference is both the conditioning image and the start latent (denoise 1)."""
    return {
        '1': {'class_type': 'UnetLoaderGGUF', 'inputs': {'unet_name': UNET}},
        '2': {'class_type': 'LoraLoaderModelOnly', 'inputs': {'model': ['1', 0], 'lora_name': LIGHTNING, 'strength_model': lora}},
        '3': {'class_type': 'CLIPLoader', 'inputs': {'clip_name': CLIP, 'type': 'qwen_image', 'device': 'default'}},
        '4': {'class_type': 'VAELoader', 'inputs': {'vae_name': VAE}},
        '5': {'class_type': 'LoadImage', 'inputs': {'image': image_name}},
        '6': {'class_type': 'TextEncodeQwenImageEditPlus', 'inputs': {'clip': ['3', 0], 'prompt': prompt, 'vae': ['4', 0], 'image1': ['5', 0]}},
        '7': {'class_type': 'TextEncodeQwenImageEditPlus', 'inputs': {'clip': ['3', 0], 'prompt': '', 'vae': ['4', 0], 'image1': ['5', 0]}},
        '8': {'class_type': 'FluxKontextMultiReferenceLatentMethod', 'inputs': {'conditioning': ['6', 0], 'reference_latents_method': 'index_timestep_zero'}},
        '9': {'class_type': 'FluxKontextMultiReferenceLatentMethod', 'inputs': {'conditioning': ['7', 0], 'reference_latents_method': 'index_timestep_zero'}},
        '10': {'class_type': 'VAEEncode', 'inputs': {'pixels': ['5', 0], 'vae': ['4', 0]}},
        '13': {'class_type': 'ModelSamplingAuraFlow', 'inputs': {'model': ['2', 0], 'shift': 3.1}},
        '14': {'class_type': 'CFGNorm', 'inputs': {'model': ['13', 0], 'strength': 1.0}},
        '11': {'class_type': 'KSampler', 'inputs': {'model': ['14', 0], 'positive': ['8', 0], 'negative': ['9', 0], 'latent_image': ['10', 0], 'seed': seed, 'steps': steps,
                                                   'cfg': cfg, 'sampler_name': 'euler', 'scheduler': 'simple', 'denoise': 1.0}},
        '12': {'class_type': 'VAEDecode', 'inputs': {'samples': ['11', 0], 'vae': ['4', 0]}},
        '15': {'class_type': 'SaveImage', 'inputs': {'images': ['12', 0], 'filename_prefix': 'local_sheet'}},
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument('--archetype', help='archetype id (art/sprites/archetypes.json): its sheet is the reference')
    src.add_argument('--blank', action='store_true', help='a blank cyan 1024 sheet as the reference (creatures with no archetype); then give the whole prompt in --prompt-file')
    txt = ap.add_mutually_exclusive_group(required=True)
    txt.add_argument('--character', help='who is drawn, in words (palette, weapon ...); wrapped by sheet_prompt()')
    txt.add_argument('--prompt-file', help='the complete prompt text')
    ap.add_argument('--out', required=True, help='folder for <tag>_s<seed>.png (+ log.jsonl)')
    ap.add_argument('--tag', required=True)
    ap.add_argument('--seeds', type=int, nargs='+', default=[1])
    ap.add_argument('--dry-run', action='store_true', help='print the prompt and stop; ComfyUI is not called')
    a = ap.parse_args(argv)
    prompt = Path(a.prompt_file).read_text(encoding='utf-8').strip() if a.prompt_file else sheet_prompt(a.character)
    if a.dry_run:
        print(prompt)
        return 0
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    ref = reference_png(a.archetype, a.blank, out / ('ref_%s.png' % a.tag))
    image_name = comfy_lib.upload_image(ref, 'local_sheet_%s.png' % a.tag)
    for seed in a.seeds:
        path = out / ('%s_s%d.png' % (a.tag, seed))
        secs, pid, _ = comfy_lib.run(workflow(image_name, prompt, seed), str(path))
        comfy_lib.append_jsonl(str(out / 'log.jsonl'), {'file': path.name, 'seed': seed, 'seconds': secs, 'prompt_id': pid, 'prompt_sha': comfy_lib.prompt_sha(prompt),
                                                         'reference': 'blank' if a.blank else a.archetype, 'unet': UNET, 'ts': time.strftime('%Y-%m-%dT%H:%M:%S')})
        print('%s  %.0fs  %s' % (path.name, secs, path))
    (out / ('prompt_%s.txt' % a.tag)).write_text(prompt, encoding='utf-8', newline='\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
