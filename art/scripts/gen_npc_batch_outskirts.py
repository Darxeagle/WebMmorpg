"""Generate portraits for the 22 "Outskirts Watch" quest-chain NPCs (TemplateId
1000004-1000025) that shipped without art. Mirrors gen_npc_batch.py's style exactly.
Run: C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe art\\scripts\\gen_npc_batch_outskirts.py
"""
import random
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

STYLE_PREFIX = ("digital painting, fantasy character concept art, semi-realistic painted shading, "
                "soft volumetric lighting, clean linework, saturated colors, dark gray background, "
                "no border, no frame, no text")
STYLE_SUFFIX = "painted illustration, video game concept art"
BASE_NEG = ("3D render, CGI, octane render, unreal engine, ray tracing, subsurface scattering, "
            "Pixar, photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, "
            "woodcut, engraving, cross-hatching, dot eyes, comic panel, border, text, watermark, "
            "low quality, bad anatomy, glow, halo, rim light, outer glow, aura, backlight, "
            "vignette")
NPC_EXTRA_NEG = ("multiple people, crowd, weapon drawn attacking, frontal view, facing camera, "
                  "front view, direct eye contact, symmetrical portrait, staring at viewer")
MONSTER_EXTRA_NEG = "human civilian clothing, friendly expression, smiling"

BATCH = [
    ("watchsergeant", 1000004,
     "full body character portrait of a battle-worn human male town-guard sergeant, chainmail "
     "hauberk under a surcoat, a stern weathered face with a short grizzled beard, hand resting on "
     "a sheathed longsword, standing at attention, shown in profile facing right, plain standing "
     "pose, watchful expression", NPC_EXTRA_NEG),
    ("outskirtsquartermaster", 1000005,
     "full body character portrait of a middle-aged human male quartermaster merchant, patched "
     "leather apron over practical traveler's clothes, a heavy canvas pack of gear and supplies "
     "slung on his back, weathered hands, tired businesslike expression, shown in profile facing "
     "right, plain standing pose", NPC_EXTRA_NEG),
    ("woundedscout", 1000006,
     "full body character portrait of an injured human male scout, torn bloodstained leather "
     "scouting gear, a rough bandage wrapped around one arm, hunched posture, wide frightened eyes, "
     "shown in profile facing right, plain standing pose, flinching expression", NPC_EXTRA_NEG),
    ("wallrat", 1000007,
     "full body creature portrait of a mangy oversized sewer rat monster, matted grey-brown fur, "
     "exposed ribs, sharp yellowed teeth bared, long scarred tail, crouched aggressive stance, "
     "shown in profile facing right", MONSTER_EXTRA_NEG),
    ("feralcur", 1000008,
     "full body creature portrait of a feral starving stray dog monster, patchy matted fur, ribs "
     "showing, foaming snarling mouth, bloodshot eyes, low aggressive crouch, shown in profile "
     "facing right", MONSTER_EXTRA_NEG),
    ("outskirtsraider", 1000009,
     "full body character portrait of a scruffy human male bandit raider, mismatched scavenged "
     "leather and metal armor, a notched hand axe, dirt-streaked face, sneering hostile expression, "
     "shown in profile facing right, aggressive stance", NPC_EXTRA_NEG),
    ("raiderwarlord", 1000010,
     "full body character portrait of a hulking scarred human male bandit warlord, heavy studded "
     "leather armor hung with trophy bones and chains, a massive notched greataxe, fierce "
     "battle-scarred face, commanding aggressive stance, shown in profile facing right", NPC_EXTRA_NEG),
    ("rangerradim", 1000011,
     "full body character portrait of a weathered human male forest ranger, dark green and brown "
     "leather woodland gear, a hood pushed back, longbow slung across his back, calm watchful "
     "expression, shown in profile facing right, plain standing pose", NPC_EXTRA_NEG),
    ("alderguardtrapper", 1000012,
     "full body character portrait of a rugged human male trapper merchant, fur-trimmed leather "
     "coat hung with pelts and traps, a bundle of dried meat and hides on his back, weathered "
     "squinting face, shown in profile facing right, plain standing pose", NPC_EXTRA_NEG),
    ("trapperansel", 1000013,
     "full body character portrait of a shaken human male trapper survivor, torn fur-trimmed coat, "
     "trembling hands, wide haunted eyes, disheveled hair, shown in profile facing right, plain "
     "standing pose, fearful expression", NPC_EXTRA_NEG),
    ("corruptedwolf", 1000014,
     "full body creature portrait of a corrupted forest wolf monster, dark mottled fur with sickly "
     "purple-black veins beneath the skin, glowing violet eyes, bared fangs, low predatory crouch, "
     "shown in profile facing right", MONSTER_EXTRA_NEG),
    ("bogwretch", 1000015,
     "full body creature portrait of a swamp bog wretch monster, bloated grey-green rotting "
     "humanoid flesh dripping mud and algae, hollow sunken eyes, hunched shambling stance, clawed "
     "hands, shown in profile facing right", MONSTER_EXTRA_NEG),
    ("rotwoodcultist", 1000016,
     "full body character portrait of a robed human cultist, tattered dark green ritual robes "
     "stained with rot, a crude wooden ritual mask, clutching a gnarled bone-tipped staff, sinister "
     "hunched stance, shown in profile facing right", NPC_EXTRA_NEG),
    ("covenmother", 1000017,
     "full body character portrait of a menacing witch boss, ragged layered dark robes woven with "
     "twigs and bones, wild grey-streaked hair, glowing malevolent green eyes, a gnarled twisted "
     "staff crackling with dark energy, imposing hunched stance, shown in profile facing right",
     NPC_EXTRA_NEG),
    ("scoutyeva", 1000018,
     "full body character portrait of a battle-scarred human female scout, dark practical leather "
     "scouting gear with a torn cloak, a long scar across one shoulder, tightly bound hair, alert "
     "wary expression, tattered map scraps tucked in her belt, shown in profile facing right, "
     "plain standing pose", NPC_EXTRA_NEG),
    ("blackspiresmuggler", 1000019,
     "full body character portrait of a shady human male smuggler merchant, dark hooded traveling "
     "coat, salvaged legionnaire gear and trinkets displayed for trade, a sly guarded expression, "
     "shown in profile facing right, plain standing pose", NPC_EXTRA_NEG),
    ("deserterjoran", 1000020,
     "full body character portrait of a nervous human male army deserter, half-stripped tarnished "
     "legion armor mixed with civilian rags, unkempt hair, a furtive anxious glance, shown in "
     "profile facing right, plain standing pose, wary expression", NPC_EXTRA_NEG),
    ("risensoldier", 1000021,
     "full body creature portrait of an undead risen soldier, rotting corroded legion armor, "
     "decayed grey flesh, hollow glowing eye sockets, a rusted broken sword, shambling stance, "
     "shown in profile facing right", MONSTER_EXTRA_NEG),
    ("skeletallegionnaire", 1000022,
     "full body creature portrait of a skeletal legionnaire, bare bone frame in corroded "
     "ceremonial legion armor and helm, a tattered legion banner fragment, glowing eye sockets, a "
     "rusted short sword raised, shown in profile facing right", MONSTER_EXTRA_NEG),
    ("fanaticcultist", 1000023,
     "full body character portrait of a frenzied fanatic cultist, ragged dark ritual robes with "
     "crude painted sigils, wild unkempt hair, a jagged sacrificial dagger raised, manic glowing "
     "eyes, shown in profile facing right, aggressive stance", NPC_EXTRA_NEG),
    ("eliteguardcaptain", 1000024,
     "full body character portrait of an undead elite guard captain boss, ornate corroded legion "
     "plate armor with a tattered captain's cloak, a glowing rune-etched greatsword, a skeletal "
     "face beneath a cracked helm, imposing commanding stance, shown in profile facing right",
     NPC_EXTRA_NEG),
    ("kaelthorn", 1000025,
     "full body character portrait of an imposing undead commander boss, shattered black-and-gold "
     "legion plate armor, a long tattered ceremonial cloak, glowing baleful red eyes beneath a "
     "broken horned helm, wielding a massive rune-etched greatsword crackling with dark energy, "
     "imposing dominant stance, shown in profile facing right", NPC_EXTRA_NEG),
]


def main():
    only = sys.argv[1:] if len(sys.argv) > 1 else None
    for slug, tid, subject, extra_neg in BATCH:
        if only and slug not in only:
            continue
        pos = f"{STYLE_PREFIX}, {subject}, {STYLE_SUFFIX}"
        neg = f"{BASE_NEG}, {extra_neg}"
        seed = random.randint(0, 2**31 - 1)
        out = fr"art\images\paint_{slug}_v1.png"
        print(f"=== {slug} (template {tid}, seed {seed}) -> {out} ===", flush=True)
        result = subprocess.run(
            [GEN, SCRIPT, pos, "--negative", neg, "--seed", str(seed), "--cfg", "1.6",
             "--timeout", "1800", "--out", out],
            capture_output=True, text=True,
        )
        print(result.stdout)
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)
            sys.exit(1)


if __name__ == "__main__":
    main()
