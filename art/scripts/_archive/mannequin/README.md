> **HISTORICAL (2026-10-25).** Characters are now ONE row of frames facing right plus a client mirror, drawn from an archetype sheet (`art/scripts/sprite_pipeline/README.md`), so the guides for the S / E / N
> views are not made any more. The tool moved to `art/scripts/_archive/mannequin/` and the `mannequin` / `generate --guide` commands of `sprite_pipeline` were removed (git history keeps them). The text below describes how it worked.

# Mannequin pose guides (3D blockout -> AI paint-over)

An image model cannot be made to alternate the legs or turn the body of a character across independent calls, but it follows a *picture of a pose* well.
This tool renders a grey 3D mannequin in real animation frames (idle, one walk step, sword wind-up, sword strike) from the game's four sides and
hands the 2x2 sheet to `generate poses --guide`, which asks the model to repaint the character in exactly those poses.

Offline only. Nothing here runs in the game, nothing needs an API key (the generation step afterwards still does, as before).

Why it exists: the owner asked (2026-10-18) for 3D blockouts rendered from a human mannequin with real animations, then painted over by the image model, because AI-only frames never gave real leg motion or
body turns across independent calls (he rejected the AI-only walks several times).

**The recipe that worked** (the player set `recruit3dx`): render the guide per direction (S, E, N) with the `mannequin` command; send ONE clean idle cell of the character as the design reference (`--ref`) plus the guide
(`--guide`, always the LAST reference); keep every pose phrase out of the prompt (the guided prompt names each cell only as "the pose of the mannequin in its X cell"); for a two-handed weapon add `--guide-two-handed`.
Never pass a whole pose sheet as the design reference: the model copies its poses and ignores the guide. Generation at `low`, 2 candidates per direction, cost about $0.03 per call.

## What is used (all CC0, downloaded once into `D:/Projects/Claude/assets/3d_animation_packs/`, outside the repo)

| pack | what for | file |
|---|---|---|
| Quaternius *Universal Animation Library* (Standard, 15 MB) | `Idle_Loop`, `Walk_Loop`, `Sword_Attack`, 40 more | `pack_ual1/x/.../Unreal-Godot/UAL1_Standard.glb` (contains the Mannequin mesh too) |
| Quaternius *Universal Animation Library 2* (Standard, 17 MB) | `Sword_Regular_A/B/C`, `Sword_Heavy_Combo`, shield, slide ... + the female mannequin | `pack_ual2/x/.../Unreal-Godot/UAL2_Standard.glb`, `Female Mannequin/Unreal-Godot/Mannequin_F.glb` |
| KayKit *Character Animations* Free 1.1 (14 MB, kaylousberg.itch.io/kaykit-character-animations) | clean game-style 1H sword animations (`Melee_1H_Attack_Chop/Slice_Diagonal/Slice_Horizontal/Stab`, `Melee_Block`, `Idle_A`, `Walking_*`), a DIFFERENT 21-bone rig (`Rig_Medium`), retargeted onto the Quaternius mannequin | `pack_kaykit_anims/x/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/*.glb` (its own chibi mannequin is NOT used) |
| Mixamo (Adobe, free incl. commercial use, raw files NOT to be redistributed: they stay in the packs folder outside the repo) | real mocap, `Pro Melee Axe Pack` (one-handed weapon, no shield): `Standing Idle`, `Standing Walk Forward`, `Standing Melee Attack Horizontal/Downward/Backhand`, `Standing Melee Combo Attack Ver. 1/2`, `Standing Block Idle`; FBX Binary, 30 fps, X Bot (first file with skin, the rest without) | `D:/Projects/Claude/assets/3d_animation_packs/mixamo/*.fbx` |
| Explosive LLC *RPG Character Mecanim Animation Pack FREE* (Unity Asset Store, the user's own copy under `D:\Projects\Claude\NutakuGamesUnity\...\Assets\ExplosiveLLC\`; not redistributable, so only the packs folder outside the repo) | `2Hand-Sword` animations: Idle, Walk, Run, Attack1..11 (two-handed greatsword, clean game swings, 30 fps, 37-61 frames), animation-only FBX (3ds Max biped nodes, no skeleton) | copied to `D:/Projects/Claude/assets/3d_animation_packs/explosive/*.FBX`, baked to `explosive/baked/*.json` |
| Quaternius *Universal Base Characters* (Standard, 122 MB) | two more bodies: `Superhero_Male`, `Superhero_Female` | `pack_base_characters/x/.../Godot - UE/Superhero_*_FullBody.gltf` |

Each zip is extracted into its own `x/` folder next to it (`D:/Projects/Claude/assets/3d_animation_packs/pack_*/x/`). All of them share ONE rig (65 bones, UE-style names:
`pelvis spine_01..03 neck_01 Head clavicle_l upperarm_l lowerarm_l hand_l thigh_l calf_l foot_l ball_l ...`), so any animation plays on any body with no retargeting.
Licence: CC0 1.0 (each pack has a `License.txt`). Source: quaternius.itch.io (`universal-animation-library`, `universal-animation-library-2`, `universal-base-characters`).

## Use

```bash
cd art/scripts
python -B -m sprite_pipeline mannequin --id recruit --dirs S,E,N        # -> art/sprites/work/recruit/mannequin/guide_<DIR>.png  (+ cells/<pose>_<DIR>.png)
python -B -m sprite_pipeline generate poses --id recruit --direction E --grid 2x2 --poses idle,step_a,windup,strike --label-prefix guided \
    --ref <ONE clean picture of the character, no poses worth copying> --ref-note "..." \
    --guide ../sprites/work/recruit/mannequin/guide_E.png --candidates 2 --quality low
```

Blender is found via `--blender`, env `BLENDER`, `PATH`, or `C:/Program Files/Blender Foundation/Blender x.y/blender.exe` (tested with 5.2 LTS, headless `-b`).
`render_mannequin.py` runs inside Blender (Workbench engine, transparent PNG, orthographic camera at 25 degrees elevation, deterministic); `mannequin.py` composes the sheet.

`poses_default.json` is the whole recipe: which body, which action/frame per pose, which props show, camera, cell size. The current poses (the sword is always DRAWN, in the RIGHT hand):

| pose | source | why |
|---|---|---|
| idle | `Sword_Regular_A` 0 | upright ready stance, sword held forward-up |
| walk | `Walk_Loop` 0 + `arms_from` `Sword_Regular_A` 0 | no sword walk exists in the packs: legs and body of the walk, arms/hands of the ready stance (a hybrid) |
| windup | `Sword_Regular_A_Rec` 6 | sword raised high behind the head, readable from every side |
| strike | `Sword_Attack` 10 (E) / `Sword_Regular_A_Rec` 9 (S, N) via `by_dir` | a lunge with the sword thrust forward is clear from the side; from the front/back it foreshortens to a short rod, so S and N take a cross-body cut |

A pose may carry `by_dir` {DIR: {action, frame, arms_from}} to use another frame for one direction, `arms_from` {action, frame} to copy the arm/hand bones of another action, and `hand_offset` (default: `fist`, see below).
Copy the file and pass `--config` to try other frames/bodies. Animations that were looked at and NOT used: `Sword_Regular_B/C` and `Sword_Heavy_Combo` (acrobatic lunges, rolls, a sword dragged on the ground), `Sword_Dash`, `Sword_Block`.

## Lessons from the first tests (recruit, quality low)

* Give the generator the design from ONE clean picture (the idle cell of the character), not a whole pose sheet; and remove EVERY pose phrase from the prompt (a guided prompt lists each cell only as "the pose of the mannequin in its X cell"
  and drops the brief's weapon-carry wording). With the old E sheet as a reference plus the pose phrases the model reproduced the old poses and ignored the guide (first test: the guided E sheet was a copy of the unguided one).
* The sword grip matters more than anything else: a sword in the wrong axis makes the arms look broken. The fingers curl about the hand bone's local Z (the knuckle line pinky -> index), so the blade lies along `hand_r` +Z and the grip sits at the
  centre of the curled fingers (mean of `index_02_r .. pinky_02_r` heads). An axis picked by eye (+X from the wrist) gave "arms and sword pointing nowhere".
* The guide's sword is a plain box blade: it only marks position and direction. No scabbard in the guide (config `scabbard: false`); the prompt says any scabbard on the hip stays empty.
* Rig facts (for editing the script): bone local axes of `pelvis` are X = character's left, Y = up, Z = forward.
  The animations key location, rotation AND scale of every bone, so proportions cannot be changed with pose-bone scale on top of an action (bake with "apply pose as rest" first).
  A hybrid (`arms_from`) works by copying the arm bones' local pose and detaching the action, so it must be the last thing done for that pose.

## KayKit retarget (`poses_kaykit.json`)

The Quaternius sword animations are acrobatic and hard to read. The KayKit ones are clean, but their rig is a chibi (hips 0.41 m high, huge head) with other bone names, so `retarget.py` moves their poses onto the Quaternius mannequin:
both rigs rest in the same T-pose facing -Y, so every mapped bone gets the same WORLD rotation change from its rest (delta = R_src_posed * R_src_rest^-1; R_dst = delta * R_dst_rest), solved top-down into local pose rotations;
hips travel is scaled by the ratio of hip heights, the 3 Quaternius spine bones share KayKit's `spine`/`chest`, the neck takes half of the head's turn, fingers are copied from a Quaternius pose that grips a sword (`fingers_from`).
No foot planting: it is a pose guide, not a game animation. `retarget_sources` in the config names the source files; a pose uses `"retarget": {"source": "kaykit", "action": "...", "frame": n}`, and `arms_from` may take a retargeted pose too
(`poses_kaykit.json` walks with the Quaternius `Walk_Loop` legs and the arms of the KayKit idle so idle and walk carry the sword the same way). Current KayKit set: idle `Idle_A` 0, walk hybrid, windup `Melee_1H_Attack_Chop` 9
(sword high overhead, readable from every side), strike `Chop` 15 for E and `Slice_Horizontal` 12 for S/N (a sideways sweep: a thrust would foreshorten head-on).

## Authored poses (`poses_authored.json`): no animation library at all

When no free animation reads well, the four key poses are posed by hand with `authored.py` (IK in Blender, no downloads, fully editable). A pose lists, in the CHARACTER frame
(right, forward, up in metres, origin on the ground between the feet; the rig faces -Y so world = (-right, -forward, up)): `pelvis` {pos, yaw, lean, side}, `spine` {lean, twist, side},
`head` {yaw, pitch}, `foot_l`/`foot_r` {pos = the ANKLE, yaw, pitch (+ = heel up), knee hint}, `hand_r` (the sword hand) {grip = centre of the fist, blade = where the blade points, roll, elbow hint},
`hand_l` {wrist, fingers, roll, elbow hint}. Angles are degrees; yaw + turns toward the character's LEFT, lean + is forward. The script puts empties at the targets (children of the viewing pivot so they turn with the rig),
adds a two-bone IK to both arms and both legs, Copy Rotation to hands and feet, finds the elbow/knee plane by trying pole angles until the joint lands next to its hint, and solves the spine/head top-down (`retarget.solve_pose`).
A pose in `poses` is `{"authored": "name", "sword": "drawn", "by_dir": {"S": {"authored": "name_fb"}}}`: the front/back variants (`*_fb`) point the blade sideways (a blade pointing at the camera is a short rod),
the E poses point it forward. Set `MANNEQUIN_DEBUG=1` to print targets against the solved pose. Gotchas found the hard way: IK targets must turn with the rig (parent them to the pivot), and an IK chain that rests straight has no bend plane without a pole.

## Mixamo (`poses_mixamo.json`)

Downloaded through the user's logged-in Mixamo session (Claude in Chrome: pick the animation, Download, FBX Binary, 30 fps, no keyframe reduction, `Without Skin` except the first file). The FBX is a Mixamo rig (65 bones with
fingers, T-pose facing -Y, but 0.01 scale and a 90 degree object rotation), so `retarget.py` computes the deltas in WORLD space and maps the bones directly (`MIXAMO` profile, fingers included: the grip of the axe handle
becomes the grip of the sword). The animations are an axe pack: heavy, hunched, wide-stanced weapon swings; the sword replaces the axe at the fist, the blade along the hand's knuckle line. Current Mixamo set: idle `Standing Idle` 1,
walk `Standing Walk Forward` 16, windup `Standing Melee Attack Downward` 25 (weapon raised high behind), strike `Downward` 28 (E) / 31 (S, N). Other candidates looked at: `Horizontal`, `Backhand`, `Combo` 1/2, `Block`.
Mixamo's own Sword And Shield packs were not used (the shield arm), nor the Great Sword pack (two hands).
Credentials: nothing was typed for the owner. This worked only because his Chrome was already logged in to Mixamo and he said to use it; a site that wants an account or his e-mail (MoCap Online) is skipped, and the
owner is asked instead.

## Explosive LLC greatsword (`poses_explosive.json`, two hands)

The pack's FBX files hold only animated nodes (Blender imports them as empties, no armature), so `bake_unity_anim.py` samples them once into JSON (`blender -b --python bake_unity_anim.py -- OUT_DIR REST_FBX ANIM_FBX...`
with `RPG-Character.FBX` as the T-pose rest: world rotation of every node per frame + the pelvis position) and `retarget.BakedSource` + the `explosive` profile (3ds Max biped names `B_Pelvis B_Spine B_R_UpperArm ... B_R_Finger01`,
5 fingers) move the poses onto the mannequin. The rest pose faces -Y like ours (the source character is 2.3 m tall in Unity units: the hip travel is scaled by the pelvis-height ratio). The sword is held with TWO hands:
the right fist carries the blade, the left hand is where the animation puts it (on the grip). Current set: idle `Idle` 1 (greatsword guard, blade vertical in front), walk `Walk` 7 (a stride with the blade held in front),
windup `Attack11` 13 (both arms up, blade overhead), strike `Attack7` 13 (a diagonal slash in a lunge, readable from the front and from behind). Candidates looked at: Attack1..11 and Walk-Slow; the lunge thrusts
(Attack5, 9, 10) are clear from the side but head-on they foreshorten. A generation prompt for this set should say the sword is held with BOTH hands (add it to the ref note).

## Acting style on top of the same guide (`--pose-style`)

The guide fixes WHICH pose; a prompt can still change HOW it is performed a little. `generate poses --guide ... --pose-style "a tired heavy veteran: weight low, shoulders hunched"` adds an ACTING STYLE paragraph
(limbs, stride, blade direction and body turn stay as the mannequin has them; the text only moves the weight, the posture, the head, the loose cloth and the mood by a few degrees). Tested on the town guard with the
recruit's greatsword guide, side E, three variants (none / heavy veteran / energetic swordsman): the poses stay recognisably the same, the posture and the reach change subtly. Stronger wording makes it stronger.
`--pose-style-amount slight|clear|strong` sets how far the style may bend the poses (a few degrees / 10-20 / 20-30; the arrangement of the limbs never changes). `clear` is the useful default for a visible
character; `strong` dominates the picture and flaring cloth may pick up a tint of the key colour (clean it at ingest or stay at `clear`).

## Which guide set the owner picked, and why

Five guide sets exist as configs: A Quaternius (`poses_default.json`), B KayKit (`poses_kaykit.json`), C authored by hand (`poses_authored.json`), D Mixamo (`poses_mixamo.json`), E Unity greatsword (`poses_explosive.json`).
The owner reviewed all five side by side and picked **E** ("let's take E"); no reason was recorded. What the sets show: A is acrobatic and hard to read, B reads clean but he said it "did not fit", C is posed by hand
(he chose that over waiting for a library), D is a heavy, hunched axe pack, and E has clean game-style two-handed swings that stay readable from the front and from behind. Set E was generated at `low` (6 calls, $0.18, `--guide-two-handed`, design reference = ONE idle
cell) and became the player set `recruit3dx` (removed from the client and `shared/sprites/` on 2026-10-20, still in git history; the player set is the Warlord). The generated poses follow the guide
closely. A, B, C and D were never used for a generation; their rendered guide folders under `art/sprites/work/` were deleted and can be re-rendered with `--config`.

Earlier test of set A on a recruit (set `recruit3d`, since deleted): idle and walk followed the guide well, windup and strike roughly, and the N-view windup still put the sword in the viewer's left hand.

## The Warlord's own poses (`poses_warlord.json`, `fit_overlay.py`)

`poses_warlord.json` holds authored poses fitted to the E cells of the original Warlord sheet; `fit_overlay.py ID REF_DIR OUT.png` lays the mannequin render in blue over the reference cells to check the fit.
Rendering S, E and N from them and generating the front and back from those guides is the fix offered for the front/back views that are not turned copies of the original poses
(the deleted docs/SPRITE_VIEWS_OPENPOSE.md (see git history), section 5); it was NOT done: the shipped Warlord uses the two-point-scaled front and back sheets instead.

## Getting the packs, and open items

* Free itch.io downloads work from a script: POST the page's `download_url`, then request `/file/<id>?download_token=...`, which returns a signed link that lives about 60 seconds. Everything downloaded stays in the
  packs folder `D:/Projects/Claude/assets/3d_animation_packs/` outside the repo; Mixamo and the Unity pack are not redistributable.
* A Blender MCP server (`uvx blender-mcp`, registered at user level, needs a new Claude session and Connect in Blender) exists for poking at a scene by hand; the render path never uses it. The MPFB2 add-on (body-type
  sliders) is not installed: proportion variants need it, and it costs retargeting.
* Open: proportion variants of the mannequin (bone scale needs "apply pose as rest" first, see the rig facts), left / right limb tints on the mannequin so the generator cannot mix the sides up, and the owner's
  verdict on `recruit3dx` in the game.
