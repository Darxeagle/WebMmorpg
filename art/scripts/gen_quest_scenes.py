"""Generate the 1024x512 offer-screen scene illustration for each starter_village quest
(QuestTemplate.ImageLink — see its own doc comment). Unlike NPC/item/resourcenode art, these
are wide narrative scenes, not a character/object token: no background-removal/outline step,
the raw generation IS the final asset. Run:
    C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe art\\scripts\\gen_quest_scenes.py
"""
import random
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

STYLE_PREFIX = ("digital painting, fantasy scene illustration, cinematic wide composition, "
                "semi-realistic painted shading, dramatic lighting, saturated colors, "
                "painted illustration, video game quest concept art, no border, no frame, no text")
STYLE_SUFFIX = "painted illustration, video game concept art"
BASE_NEG = ("3D render, CGI, octane render, unreal engine, ray tracing, subsurface scattering, "
            "Pixar, photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, "
            "woodcut, engraving, cross-hatching, comic panel, border, text, watermark, UI, HUD, "
            "low quality, bad anatomy, character portrait, close-up face, vignette")

# Each entry: (slug, quest_id, scene_clause)
BATCH = [
    ("q1_predators", 1, "forest edge at dusk beside a wooden village palisade, a snarling wild "
     "horned beast prowling among the tree line, torchlight glowing from the walls behind"),
    ("q2_dangerouspaths", 2, "a dim misty forest path, a small glowing mischievous pixie spirit "
     "swirling trails of light around a confused hunter's abandoned lantern"),
    ("q3_bandits", 3, "a rocky hillside bandit camp at sunset, tents and a campfire, the silhouette "
     "of a bandit leader standing atop a boulder overlooking the valley"),
    ("q4_ironore", 4, "the warm glowing interior of a rustic village blacksmith forge, a roaring "
     "furnace, a pile of raw iron ore beside an anvil"),
    ("q5_coal", 5, "the warm glowing interior of a rustic village blacksmith forge, embers and smoke "
     "rising from the furnace, a pile of black coal beside the bellows"),
    ("q1000001_wallrats", 1000001, "newly built stone village walls at dusk, a crack in the "
     "foundation with oversized rats scurrying out, torches lighting the outskirts"),
    ("q1000002_ferals", 1000002, "a pack of snarling feral dogs blocking a dirt path outside the "
     "village outskirts at dusk, tense standoff lighting"),
    ("q1000003_scout", 1000003, "a wounded scout crouched and hiding behind rubble on the village "
     "outskirts at night, distant torchlight searching through the dark"),
    ("q1000004_warlord", 1000004, "a fortified bandit camp deep in the wilds, banners and cookfires, "
     "the imposing silhouette of a hulking bandit warlord commanding his men"),
    ("q1000005_outpost", 1000005, "a wooden watchtower outpost at the edge of a dark brooding forest "
     "at dusk, a lone ranger figure keeping watch"),
    ("q1000006_corruptedwolves", 1000006, "a corrupted forest with twisted blackened trees, wolves "
     "with glowing violet eyes and dark veined fur emerging from the shadows"),
    ("q1000007_bogcreatures", 1000007, "a murky swamp shrouded in eerie mist, shambling rotting bog "
     "creatures rising up out of the mud"),
    ("q1000008_survivor", 1000008, "a small campfire clearing at the edge of a dark forest at night, "
     "a trembling trapper huddled in a torn coat, looming trees behind him"),
    ("q1000009_covenmother", 1000009, "a dark ritual glade deep in the corrupted forest, glowing "
     "green witch-fire, bone totems, an ominous robed witch figure at the center"),
    ("q1000010_blackspire", 1000010, "barren eastern wastelands under a grim sky, a distant ruined "
     "black spire fortress on the horizon, a scout pointing toward it"),
    ("q1000011_deadgarrison", 1000011, "a barren wasteland before a ruined black fortress, rotting "
     "undead soldiers in corroded armor marching in an eerie patrol"),
    ("q1000012_legion", 1000012, "ranks of skeletal legionnaires in ceremonial corroded armor marching "
     "in tight formation before towering black fortress walls"),
    ("q1000013_deserter", 1000013, "a makeshift hideout among wasteland ruins and boulders, a nervous "
     "deserter soldier in half-stripped armor hiding in the shadows"),
    ("q1000014_gates", 1000014, "the massive gates of a black fortress flanked by armored undead guard "
     "captains holding torches, imposing and foreboding entrance"),
    ("q1000015_oathbreaker", 1000015, "the ash-strewn throne hall inside a black fortress, fallen "
     "banners and rubble, the imposing silhouette of an undead commander on a broken throne, "
     "dramatic red glow"),
]


def main():
    only = sys.argv[1:] if len(sys.argv) > 1 else None
    for slug, qid, scene in BATCH:
        if only and slug not in only:
            continue
        pos = f"{STYLE_PREFIX}, {scene}, {STYLE_SUFFIX}"
        seed = random.randint(0, 2**31 - 1)
        out = fr"art\images\quest_{slug}_v1.png"
        print(f"=== {slug} (quest {qid}, seed {seed}) -> {out} ===", flush=True)
        result = subprocess.run(
            [GEN, SCRIPT, pos, "--negative", BASE_NEG, "--seed", str(seed), "--cfg", "1.6",
             "--width", "1024", "--height", "512", "--timeout", "1800", "--out", out],
            capture_output=True, text=True,
        )
        print(result.stdout)
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)
            sys.exit(1)


if __name__ == "__main__":
    main()
