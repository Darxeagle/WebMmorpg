"""Build the style-comparison gallery HTML artifact, embedding each preview
JPEG as a base64 data URI so the page is fully self-contained.
"""
import base64
import os

BASE = os.path.dirname(os.path.dirname(__file__))  # art/
IMG_DIR = os.path.join(BASE, "images")
OUT_PATH = os.path.join(BASE, "notes", "blacksmith_style_gallery.html")


def to_data_uri(path):
    with open(path, "rb") as f:
        data = f.read()
    return "data:image/jpeg;base64," + base64.b64encode(data).decode()


def card(fname, label, note):
    return f"""
        <article class="card">
          <div class="card-media"><img src="{to_data_uri(os.path.join(IMG_DIR, fname))}" alt="{label}" loading="lazy" /></div>
          <div class="card-body">
            <h3>{label}</h3>
            <p>{note}</p>
          </div>
        </article>"""


# --- 3x3 style-axis matrix on the Blacksmith only (round 10 base, seed 801).
# Center reuses the existing round-10 render. Each axis is one phrase: at +1
# it's appended to the POSITIVE prompt, at -1 it's appended to the NEGATIVE
# prompt instead, at 0 neither. Rows = grain axis, columns = saturation axis.
MATRIX_SAT_PHRASE = "hyper-saturated neon vivid color glow"
MATRIX_GRAIN_PHRASE = "gritty film grain and vintage print texture"

MATRIX1_ROWS = [
    ("gP", "+1: добавлено в ПРОМТ", [
        ("sN", "gallery_paint_blacksmith_matrix_gP_sN.jpg", "grain +1 / sat -1"),
        ("s0", "gallery_paint_blacksmith_matrix_gP_s0.jpg", "grain +1 / sat 0"),
        ("sP", "gallery_paint_blacksmith_matrix_gP_sP.jpg", "grain +1 / sat +1"),
    ]),
    ("g0", "0: не добавлено", [
        ("sN", "gallery_paint_blacksmith_matrix_g0_sN.jpg", "grain 0 / sat -1"),
        ("s0", "gallery_paint_blacksmith_style10.jpg", "grain 0 / sat 0 (центр = раунд 10 как есть)"),
        ("sP", "gallery_paint_blacksmith_matrix_g0_sP.jpg", "grain 0 / sat +1"),
    ]),
    ("gN", "-1: добавлено в НЕГАТИВ", [
        ("sN", "gallery_paint_blacksmith_matrix_gN_sN.jpg", "grain -1 / sat -1"),
        ("s0", "gallery_paint_blacksmith_matrix_gN_s0.jpg", "grain -1 / sat 0"),
        ("sP", "gallery_paint_blacksmith_matrix_gN_sP.jpg", "grain -1 / sat +1"),
    ]),
]

MATRIX2_ANIME_PHRASE = "anime manga illustration style, cel-shaded anime rendering, Japanese RPG game art"
MATRIX2_UNREAL_PHRASE = ("Unreal Engine 5 real-time 3D render, physically based rendering, "
                         "ray-traced lighting, subsurface scattering, next-gen game cinematic screenshot")

MATRIX2_ROWS = [
    ("aP", "+1: добавлено в ПРОМТ", [
        ("uN", "gallery_paint_blacksmith_matrix2_aP_uN.jpg", "anime +1 / unreal -1"),
        ("u0", "gallery_paint_blacksmith_matrix2_aP_u0.jpg", "anime +1 / unreal 0"),
        ("uP", "gallery_paint_blacksmith_matrix2_aP_uP.jpg", "anime +1 / unreal +1"),
    ]),
    ("a0", "0: не добавлено", [
        ("uN", "gallery_paint_blacksmith_matrix2_a0_uN.jpg", "anime 0 / unreal -1"),
        ("u0", "gallery_paint_blacksmith_style10.jpg", "anime 0 / unreal 0 (центр = раунд 10 как есть)"),
        ("uP", "gallery_paint_blacksmith_matrix2_a0_uP.jpg", "anime 0 / unreal +1"),
    ]),
    ("aN", "-1: добавлено в НЕГАТИВ", [
        ("uN", "gallery_paint_blacksmith_matrix2_aN_uN.jpg", "anime -1 / unreal -1"),
        ("u0", "gallery_paint_blacksmith_matrix2_aN_u0.jpg", "anime -1 / unreal 0"),
        ("uP", "gallery_paint_blacksmith_matrix2_aN_uP.jpg", "anime -1 / unreal +1"),
    ]),
]


def matrix_section(section_label, blockquote_html, col_labels, rows_def):
    rows_html = []
    for _, row_label, cells in rows_def:
        cells_html = "\n".join(
            f"""
            <div class="matrix-cell">
              <img src="{to_data_uri(os.path.join(IMG_DIR, fname))}" alt="{note}" loading="lazy" />
              <p>{note}</p>
            </div>"""
            for _, fname, note in cells
        )
        rows_html.append(f"""
          <div class="matrix-row">
            <div class="matrix-row-label">{row_label}</div>
            <div class="matrix-row-cells">{cells_html}</div>
          </div>""")
    rows = "\n".join(rows_html)
    col_headers = "\n".join(f"<div>{c}</div>" for c in col_labels)
    return f"""
  <section>
    <p class="section-label">{section_label}</p>
    <blockquote class="style-text">
      {blockquote_html}
    </blockquote>
    <div class="matrix-col-headers">
      <div></div>
      {col_headers}
    </div>
    {rows}
  </section>"""


# --- New loop: shared STYLE clause shown above the grid, per-subject prompt
# shown as the caption under each image. Same seeds (801/802/803) and same
# per-subject prompts throughout this loop -- only the shared style clause
# varies between rounds. Newest round first.
STYLE_ROUNDS = [
    {
        "title": "Раунд 10 -- 1980s airbrushed fantasy paperback cover",
        "style": "1980s airbrushed fantasy paperback cover illustration, smooth graduated airbrush "
                 "gradients, glossy dramatic rim lighting, hyper-saturated retro color palette, hazy "
                 "atmospheric glow, sharp readable silhouette, isolated on a plain flat neutral dark gray "
                 "background, no border, no frame, no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style10.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style10.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style10.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 9 -- traditional gouache storybook illustration",
        "style": "traditional gouache storybook illustration, visible textured paper grain, soft opaque "
                 "brushstrokes, warm nostalgic color palette, gentle diffused lighting, sharp readable "
                 "silhouette, isolated on a plain flat neutral cream background, no border, no frame, no "
                 "text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style9.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style9.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style9.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 8 -- low-poly stylized 3D render",
        "style": "low-poly stylized 3D render, faceted geometric surfaces, flat-shaded polygon faces, "
                 "minimalist geometric forms, soft ambient occlusion, muted pastel color palette, clean "
                 "studio 3D lighting, sharp readable silhouette, isolated on a plain flat neutral light "
                 "gray background, no border, no frame, no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style8.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style8.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style8.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 7 -- collectible vinyl art toy figure (студийный product-фото, не иллюстрация)",
        "style": "collectible vinyl art toy figure studio product photography, smooth glossy painted "
                 "vinyl surface, soft studio softbox lighting with clean reflections, simplified rounded "
                 "forms, saturated flat toy paint colors, sharp readable silhouette, isolated on a plain "
                 "flat neutral white background, no border, no frame, no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style7.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style7.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style7.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 6 -- epic painterly fantasy illustration (Magic: The Gathering card art)",
        "style": "epic painterly fantasy illustration in the visual tradition of Magic: The Gathering "
                 "card art, richly detailed semi-realistic digital painting, dramatic cinematic lighting, "
                 "deep saturated color depth, atmospheric depth of field, sharp readable silhouette, "
                 "isolated on a plain flat neutral gray background, no border, no frame, no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style6.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style6.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style6.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 5 -- gothic ink illustration (Darkest Dungeon)",
        "style": "gothic ink illustration in the visual tradition of Darkest Dungeon, heavy graphic "
                 "linework with dramatic angular hatching, high contrast chiaroscuro, muted desaturated "
                 "palette with a single accent color, theatrical dread-inducing lighting, sharp readable "
                 "silhouette, isolated on a plain flat neutral dark background, no border, no frame, no "
                 "text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style5.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style5.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style5.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 4 -- hand-painted MMORPG texture art (World of Warcraft)",
        "style": "hand-painted MMORPG texture art in the visual tradition of World of Warcraft, warm "
                 "painterly rendering with visible painted brush texture, exaggerated blocky heroic "
                 "forms, saturated warm fantasy color grading, soft ambient lighting with a warm key "
                 "light, sharp readable silhouette, isolated on a plain flat neutral gray background, no "
                 "border, no frame, no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style4.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style4.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style4.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 3 -- clean cel-shaded 3D-hybrid (Genshin Impact) -- ушёл в плоский мобильный вид",
        "style": "clean cel-shaded stylized 3D-render hybrid in the visual tradition of Genshin Impact, "
                 "soft cel shading blended with painterly gradients, vibrant pastel-saturated color "
                 "palette, bright even studio lighting, crisp clean linework, sharp readable silhouette, "
                 "isolated on a plain flat neutral light gray background, no border, no frame, no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style3.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style3.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style3.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 2 -- gritty dark-fantasy oil painting (Diablo)",
        "style": "gritty dark-fantasy oil painting concept art in the visual tradition of Diablo, thick "
                 "impasto brushwork, chiaroscuro lighting with deep shadow and a single dramatic light "
                 "source, desaturated moody color grading with selective warm highlights, sharp readable "
                 "silhouette, isolated on a plain flat neutral dark gray background, no border, no frame, "
                 "no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_style2.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_style2.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_style2.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
    {
        "title": "Раунд 1 -- style-only клауза (пропорции/реквизит/лицо ушли в per-subject)",
        "style": "stylized fantasy game character art, painterly digital illustration in the visual "
                 "tradition of Lineage II MMORPG concept art, confident painterly brushwork, rich "
                 "saturated color palette, dramatic accent lighting, sharp readable silhouette, clean "
                 "edges suitable for a game character icon, isolated on a plain flat neutral gray "
                 "background, no border, no frame, no text",
        "subjects": [
            {
                "file": "gallery_paint_blacksmith_v2.jpg",
                "name": "Blacksmith",
                "prompt": "full body character portrait of a burly fantasy blacksmith NPC with a stocky "
                          "compact build and a slightly oversized head, sharp angular nose and strong "
                          "jawline (not bulbous, not rounded), sooty scarred forearms, thick beard, stern "
                          "focused expression, wearing a heavy scorched leather smith's apron over a "
                          "sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
                          "glowing embers and scattered tools, standing pose",
            },
            {
                "file": "gallery_paint_bogstalker_v9.jpg",
                "name": "Bog Stalker (монстр)",
                "prompt": "full body creature portrait of a bog stalker swamp monster with an oversized "
                          "head and a short squat torso, disproportionately long dangling clawed arms, "
                          "slimy mottled green-brown hide, hunched predatory crouch, glowing pale eyes, "
                          "standing amid dripping swamp reeds and mud with a rotted wooden post half-sunk "
                          "in the mire",
            },
            {
                "file": "gallery_paint_frostwolf_v9.jpg",
                "name": "Frost Wolf (животное)",
                "prompt": "full body portrait of a frost wolf with an oversized head and a compact stout "
                          "body, thick icy-blue and white fur, sharp fangs, glowing pale blue eyes, faint "
                          "frost mist rising off its coat, alert prowling stance on a frozen rocky "
                          "outcrop with icicles",
            },
        ],
    },
]


def style_round_section(round_):
    cards = "\n".join(
        f"""
        <article class="card">
          <div class="card-media"><img src="{to_data_uri(os.path.join(IMG_DIR, s['file']))}" alt="{s['name']}" loading="lazy" /></div>
          <div class="card-body">
            <h3>{s['name']}</h3>
            <p class="subject-prompt">{s['prompt']}</p>
          </div>
        </article>"""
        for s in round_["subjects"]
    )
    return f"""
  <section>
    <p class="section-label">{round_['title']}</p>
    <blockquote class="style-text">{round_['style']}</blockquote>
    <div class="grid">
      {cards}
    </div>
  </section>"""


def main():
    animeclean_final_cards = "\n".join([
        card("gallery_paint_blacksmith_animeclean_v2.jpg", "Blacksmith (NPC)", "молот в руках, без наковальни/свечения, seed 801"),
        card("gallery_paint_bogstalker_animeclean_v1.jpg", "Bog Stalker (монстр)", "без грязи/травы/свечения, seed 802"),
        card("gallery_paint_frostwolf_animeclean_v1.jpg", "Frost Wolf (животное)", "без льда/камня/свечения, seed 803"),
    ])

    animeclean_cards = "\n".join([
        card("gallery_paint_blacksmith_animeclean_v2.jpg", "Anime, v2 -- молот оставлен",
             "убрано свечение, убраны наковальня/инструменты, молот в руках вернули -- итоговый кандидат, seed 801"),
        card("gallery_paint_blacksmith_animeclean_v1.jpg", "Anime, v1 -- совсем без реквизита",
             "убраны 'glossy dramatic rim lighting' и 'hazy atmospheric glow' (источник свечения по контуру), убран весь реквизит включая молот, seed 801"),
    ])

    animeplus_cards = "\n".join([
        card("gallery_paint_blacksmith_animeplus_01_chibihead.jpg", "01 -- larger head ratio", "не сработало -- пропорции почти не изменились"),
        card("gallery_paint_blacksmith_animeplus_02_action.jpg", "02 -- action pose", "не сработало -- та же статичная поза"),
        card("gallery_paint_blacksmith_animeplus_03_celshade.jpg", "03 -- multi-tone cel-shade", "не сработало -- почти неотличимо от базы"),
        card("gallery_paint_blacksmith_animeplus_04_cool.jpg", "04 -- холодная палитра", "СРАБОТАЛО -- явный сдвиг в синие тона"),
        card("gallery_paint_blacksmith_animeplus_05_scars.jpg", "05 -- шрамы/тату", "СРАБОТАЛО -- тату и лысина появились"),
        card("gallery_paint_blacksmith_animeplus_06_aura.jpg", "06 -- магическая аура", "не сработало -- обычное свечение, не аура"),
        card("gallery_paint_blacksmith_animeplus_07_hair.jpg", "07 -- борода с бусинами, ирокез", "СРАБОТАЛО -- причёска реально другая"),
        card("gallery_paint_blacksmith_animeplus_08_armor.jpg", "08 -- доспехи/наплечники", "СРАБОТАЛО -- броня появилась"),
        card("gallery_paint_blacksmith_animeplus_09_lean.jpg", "09 -- стройное тело", "не сработало -- тело осталось коренастым"),
        card("gallery_paint_blacksmith_animeplus_10_sunset.jpg", "10 -- закатный фон", "СРАБОТАЛО -- фон перестал быть плоским серым"),
    ])

    form_cards = "\n".join([
        card("gallery_paint_blacksmith_form11_ogre.jpg", "11 -- Ogre (dark oil painting)",
             "hulking top-heavy torso, small head, stumpy legs, seed 901 -- форма реально сменилась"),
        card("gallery_paint_blacksmith_form12_lanky.jpg", "12 -- Lanky (gothic ink)",
             "просили gaunt elongated tall frame, seed 902 -- форма НЕ сменилась, тело осталось обычным мускулистым"),
        card("gallery_paint_blacksmith_form13_chibiball.jpg", "13 -- Chibi-ball (vinyl toy)",
             "огромная круглая голова, крошечное тело-шар, seed 903 -- форма реально сменилась"),
        card("gallery_paint_blacksmith_form14_blocky.jpg", "14 -- Blocky (low-poly)",
             "угловатый плитоподобный торс, кубическая голова, seed 904 -- форма реально сменилась"),
        card("gallery_paint_blacksmith_form15_superhero.jpg", "15 -- Superhero (comic ink)",
             "гипертрофированные мышцы, тонкая талия, seed 905 -- форма реально сменилась"),
        card("gallery_paint_blacksmith_form16_goblin.jpg", "16 -- Goblin (painterly)",
             "просили short hunched stooped stance, seed 906 -- форма НЕ сменилась, вышел скорее орк в полный рост"),
        card("gallery_paint_blacksmith_form17_statue.jpg", "17 -- Bronze statue",
             "монументальная масса, бронза с патиной, seed 907 -- форма реально сменилась"),
    ])

    matrix2_html = matrix_section(
        "Матрица 3x3 #2 -- смешение целых стилей/медиумов (Blacksmith, раунд 10 = центр)",
        f'База -- раунд 10 без изменений.<br/>'
        f'Ось X (anime): "{MATRIX2_ANIME_PHRASE}" -- при +1 добавлено в промт, при -1 добавлено в негатив.<br/>'
        f'Ось Y (Unreal/3D): "{MATRIX2_UNREAL_PHRASE}" -- при +1 добавлено в промт, при -1 добавлено в негатив.',
        ["unreal -1 (негатив)", "unreal 0", "unreal +1 (промт)"],
        MATRIX2_ROWS,
    )
    matrix1_html = matrix_section(
        "Матрица 3x3 #1 -- поверхностные атрибуты (Blacksmith, раунд 10 = центр)",
        f'База -- раунд 10 без изменений.<br/>'
        f'Ось X (насыщенность): "{MATRIX_SAT_PHRASE}" -- при +1 добавлено в промт, при -1 добавлено в негатив.<br/>'
        f'Ось Y (зерно/текстура плёнки): "{MATRIX_GRAIN_PHRASE}" -- при +1 добавлено в промт, при -1 добавлено в негатив.',
        ["sat -1 (негатив)", "sat 0", "sat +1 (промт)"],
        MATRIX1_ROWS,
    )
    style_rounds_html = "\n".join(style_round_section(r) for r in STYLE_ROUNDS)

    clean_split_cards = "\n".join([
        card("gallery_paint_blacksmith_v2.jpg", "Blacksmith", "стиль без пропорций/тела; per-subject несёт свои пропорции + наковальню + острый нос — картошка пропала"),
        card("gallery_paint_bogstalker_v9.jpg", "Bog Stalker (монстр)", "тот же разделённый промт — торс/руки/сцена (коряга в болоте) в per-subject части"),
        card("gallery_paint_frostwolf_v9.jpg", "Frost Wolf (животное)", "тот же разделённый промт — пропорции + ледяная глыба в per-subject части"),
    ])

    blacksmith_card = card("gallery_paint_blacksmith_v1.jpg", "Blacksmith (заменяет Merchant)",
                           "тот же стиль (Lineage II, cfg 1.6, shape-shift), но 'portly'/'thick mustache' заменены на 'burly'/'thick beard' — типаж толстяка-картошки исчез")

    paint_cards_v9_11 = "\n".join([
        card("gallery_paint_merchant_v9.jpg", "Merchant — вариант A", "gritty painted dark-fantasy concept art, moody lighting, seed 601, cfg 1.8"),
        card("gallery_paint_merchant_v10.jpg", "Merchant — вариант B", "clean cel-shaded MOBA hero splash art, чёрный контур, seed 602, cfg 1.8"),
        card("gallery_paint_merchant_v11.jpg", "Merchant — вариант C", "та же Lineage II формула, cfg поднят до 2.2 — ушло в глянцевый 3D/Pixar-вид, seed 603"),
    ])

    paint_cards_v8 = card("gallery_paint_bogstalker_v8.jpg", "Bog Stalker (монстр)",
                           "seed 504, cfg 1.6, торс сжат отдельно от рук ('short squat torso' + 'disproportionately long dangling arms') — форма наконец сменилась без потери длинных клешней")

    paint_cards_v7 = "\n".join([
        card("gallery_paint_merchant_v7.jpg", "Merchant (NPC)", "новый seed 501, cfg 1.6, усиленный body-shape промт — форма реально сменилась: голова крупнее, тело компактнее"),
        card("gallery_paint_bogstalker_v7.jpg", "Bog Stalker (монстр)", "seed 502, cfg 1.6 — эффект слабый, 'short stocky body' конфликтует с 'elongated clawed limbs'"),
        card("gallery_paint_frostwolf_v7.jpg", "Frost Wolf (животное)", "seed 503, cfg 1.6 — форма сменилась хорошо, крупная голова, компактный корпус"),
    ])

    paint_cards_v6 = "\n".join([
        card("gallery_paint_merchant_v6.jpg", "Merchant (NPC)", "+ 'anime' в стиле, ограничение 'not anime/not chibi' снято, seed 401 — рисовка не сдвинулась к аниме"),
        card("gallery_paint_bogstalker_v6.jpg", "Bog Stalker (монстр)", "+ 'anime' в стиле, seed 402 — тот же силуэт, чуть другой ракурс"),
        card("gallery_paint_frostwolf_v6.jpg", "Frost Wolf (животное)", "+ 'anime' в стиле, seed 403 — почти идентичен v4/v5"),
    ])

    paint_cards_v5 = "\n".join([
        card("gallery_paint_merchant_v5.jpg", "Merchant (NPC)", "+ pixar, clash of clans в негативе, seed 401 — визуально идентичен v4"),
        card("gallery_paint_bogstalker_v5.jpg", "Bog Stalker (монстр)", "+ pixar, clash of clans в негативе, seed 402 — визуально идентичен v4"),
        card("gallery_paint_frostwolf_v5.jpg", "Frost Wolf (животное)", "+ pixar, clash of clans в негативе, seed 403 — визуально идентичен v4"),
    ])

    paint_cards_v4 = "\n".join([
        card("gallery_paint_merchant_v4.jpg", "Merchant (NPC)", "конкурирующие якоря убраны, только Lineage II, seed 401 — почти идентичен v1/v3"),
        card("gallery_paint_bogstalker_v4.jpg", "Bog Stalker (монстр)", "конкурирующие якоря убраны, только Lineage II, seed 402 — почти идентичен v1/v3"),
        card("gallery_paint_frostwolf_v4.jpg", "Frost Wolf (животное)", "конкурирующие якоря убраны, только Lineage II, seed 403 — чуть более плоская заливка, без rim-light"),
    ])

    paint_cards_v3 = "\n".join([
        card("gallery_paint_merchant_v3.jpg", "Merchant (NPC)", "+ Lineage II, без costume-акцента, seed 401"),
        card("gallery_paint_bogstalker_v3.jpg", "Bog Stalker (монстр)", "+ Lineage II, без costume-акцента, seed 402 — силуэт восстановлен"),
        card("gallery_paint_frostwolf_v3.jpg", "Frost Wolf (животное)", "+ Lineage II, без costume-акцента, seed 403 — снова четвероногий"),
    ])

    paint_cards_v2 = "\n".join([
        card("gallery_paint_merchant_v2.jpg", "Merchant (NPC)", "+ Lineage II + ornate ceremonial costume, seed 401"),
        card("gallery_paint_bogstalker_v2.jpg", "Bog Stalker (монстр)", "+ Lineage II + ornate ceremonial costume, seed 402 — сломало силуэт: стал бронированным гуманоидом"),
        card("gallery_paint_frostwolf_v2.jpg", "Frost Wolf (животное)", "+ Lineage II + ornate ceremonial costume, seed 403 — сломало силуэт: стал двуногим рыцарем"),
    ])

    paint_cards_v1 = "\n".join([
        card("gallery_paint_merchant_v1.jpg", "Merchant (NPC)", "painterly game splash-icon art, seed 401"),
        card("gallery_paint_bogstalker_v1.jpg", "Bog Stalker (монстр)", "painterly game splash-icon art, seed 402"),
        card("gallery_paint_frostwolf_v1.jpg", "Frost Wolf (животное)", "painterly game splash-icon art, seed 403"),
    ])

    anime_cards_v1 = "\n".join([
        card("gallery_anime_merchant_v1.jpg", "Merchant (NPC)", "anime video game character art, seed 301"),
        card("gallery_anime_bogstalker_v1.jpg", "Bog Stalker (монстр)", "anime video game character art, seed 302"),
        card("gallery_anime_frostwolf_v1.jpg", "Frost Wolf (животное)", "anime video game character art, seed 303"),
    ])

    cross_cards_v1 = "\n".join([
        card("gallery_cross_merchant_v1.jpg", "Merchant (NPC)", "базовый woodcut-стиль, seed 201"),
        card("gallery_cross_bogstalker_v1.jpg", "Bog Stalker (монстр)", "базовый woodcut-стиль, seed 202"),
        card("gallery_cross_frostwolf_v1.jpg", "Frost Wolf (животное)", "базовый woodcut-стиль, seed 203"),
    ])

    cross_cards_v2 = "\n".join([
        card("gallery_cross_merchant_v2.jpg", "Merchant (NPC)", "+ dense intricate crosshatching, seed 201"),
        card("gallery_cross_bogstalker_v2.jpg", "Bog Stalker (монстр)", "+ dense intricate crosshatching, seed 202"),
        card("gallery_cross_frostwolf_v2.jpg", "Frost Wolf (животное)", "+ dense intricate crosshatching, seed 203"),
    ])

    cross_cards_v3 = "\n".join([
        card("gallery_cross_merchant_v3.jpg", "Merchant (NPC)", "+ naturalistic eyes (не dot/button eyes), seed 201"),
        card("gallery_cross_bogstalker_v3.jpg", "Bog Stalker (монстр)", "+ naturalistic eyes, seed 202"),
        card("gallery_cross_frostwolf_v3.jpg", "Frost Wolf (животное)", "+ naturalistic eyes, seed 203"),
    ])

    html = f"""<title>Гравюра — кросс-тест стиля</title>
<style>
  :root {{
    --bg: #17140f;
    --panel: #211c16;
    --panel-border: #3a2f24;
    --text: #ece3d4;
    --text-dim: #a89a89;
    --accent: #d97b3f;
  }}
  @media (prefers-color-scheme: light) {{
    :root {{
      --bg: #f6f1e9;
      --panel: #ffffff;
      --panel-border: #e2d8c8;
      --text: #26201a;
      --text-dim: #6f6255;
      --accent: #b85c2b;
    }}
  }}
  :root[data-theme="dark"] {{
    --bg: #17140f; --panel: #211c16; --panel-border: #3a2f24;
    --text: #ece3d4; --text-dim: #a89a89; --accent: #d97b3f;
  }}
  :root[data-theme="light"] {{
    --bg: #f6f1e9; --panel: #ffffff; --panel-border: #e2d8c8;
    --text: #26201a; --text-dim: #6f6255; --accent: #b85c2b;
  }}

  * {{ box-sizing: border-box; }}
  body {{
    background: var(--bg);
    color: var(--text);
    font-family: Georgia, "Times New Roman", serif;
    margin: 0;
    padding: 2.5rem 1.5rem 4rem;
  }}
  .wrap {{ max-width: 1000px; margin: 0 auto; }}

  header {{ margin-bottom: 2.25rem; max-width: 640px; }}
  .eyebrow {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    text-transform: uppercase;
    letter-spacing: 0.14em;
    font-size: 0.72rem;
    color: var(--accent);
    margin: 0 0 0.6rem;
  }}
  h1 {{ font-size: 2rem; line-height: 1.15; margin: 0 0 0.6rem; text-wrap: balance; }}
  header p {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: var(--text-dim);
    font-size: 0.98rem;
    line-height: 1.55;
    margin: 0;
  }}

  .grid {{
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 1.4rem;
  }}
  .section-label {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    font-size: 0.72rem;
    color: var(--text-dim);
    margin: 0 0 0.9rem;
  }}
  section {{ margin-bottom: 2.75rem; }}

  .style-text {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 0.9rem;
    line-height: 1.5;
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--panel-border);
    border-left: 3px solid var(--accent);
    border-radius: 4px;
    padding: 0.9rem 1.1rem;
    margin: 0 0 1.4rem;
  }}

  .card {{
    background: var(--panel);
    border: 1px solid var(--panel-border);
    border-radius: 4px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }}
  .card-media {{ aspect-ratio: 3 / 4; overflow: hidden; background: var(--panel-border); }}
  .card-media img {{ width: 100%; height: 100%; object-fit: cover; display: block; }}
  .card-body {{ padding: 0.9rem 1rem 1.1rem; display: flex; flex-direction: column; gap: 0.3rem; }}
  .card-body h3 {{ font-size: 1.05rem; margin: 0; line-height: 1.25; }}
  .card-body p {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 0.86rem;
    line-height: 1.45;
    color: var(--text-dim);
    margin: 0;
  }}
  .card-body p.subject-prompt {{
    font-size: 0.78rem;
    line-height: 1.5;
  }}

  .matrix-col-headers {{
    display: grid;
    grid-template-columns: 90px repeat(3, 1fr);
    gap: 0.8rem;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 0.72rem;
    color: var(--text-dim);
    text-align: center;
    margin-bottom: 0.6rem;
  }}
  .matrix-row {{
    display: grid;
    grid-template-columns: 90px 1fr;
    gap: 0.8rem;
    align-items: center;
    margin-bottom: 0.8rem;
  }}
  .matrix-row-label {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 0.78rem;
    color: var(--text-dim);
    text-align: right;
    line-height: 1.3;
  }}
  .matrix-row-cells {{
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 0.8rem;
  }}
  .matrix-cell {{
    background: var(--panel);
    border: 1px solid var(--panel-border);
    border-radius: 4px;
    overflow: hidden;
  }}
  .matrix-cell img {{ width: 100%; display: block; }}
  .matrix-cell p {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 0.72rem;
    color: var(--text-dim);
    text-align: center;
    margin: 0.35rem 0 0.5rem;
  }}
</style>

<div class="wrap">
  <header>
    <p class="eyebrow">WebMmorpg — арт-направление NPC</p>
    <h1>Гравюра: один стиль на трёх типах персонажей</h1>
    <p>Тот же промпт применён к NPC, монстру и животному — проверка, держится ли стиль одинаково на всех трёх.</p>
  </header>

  <section>
    <p class="section-label">ФИНАЛ -- проверено на всех трёх: NPC/монстр/животное, без rim-glow, без лишнего реквизита</p>
    <div class="grid">
      {animeclean_final_cards}
    </div>
  </section>

  <section>
    <p class="section-label">Anime, финальная чистка: без rim-glow, без лишнего реквизита</p>
    <div class="grid">
      {animeclean_cards}
    </div>
  </section>

  <section>
    <p class="section-label">10 доп. промтов на базе anime+ (matrix2 anime+1/unreal 0), тот же seed 801 -- конкретные объекты/цвет сработали, поза/пропорции/абстрактное нет</p>
    <div class="grid">
      {animeplus_cards}
    </div>
  </section>

  <section>
    <p class="section-label">Раунды 11-17 -- новый seed на каждый + явный form-директив (не только кисть, но и силуэт тела)</p>
    <div class="grid">
      {form_cards}
    </div>
  </section>

{matrix2_html}
{matrix1_html}
{style_rounds_html}

  <section>
    <p class="section-label">Промт переписан: общая клауза — только стиль/рендер, пропорции+реквизит+лицо ушли в per-subject часть</p>
    <div class="grid">
      {clean_split_cards}
    </div>
  </section>

  <section>
    <p class="section-label">Blacksmith вместо Merchant — per-subject описание поменяно, стиль тот же</p>
    <div class="grid">
      {blacksmith_card}
    </div>
  </section>

  <section>
    <p class="section-label">v9-v11 — три явно разных направления на Merchant (пока только он, для быстрой сверки расхождения)</p>
    <div class="grid">
      {paint_cards_v9_11}
    </div>
  </section>

  <section>
    <p class="section-label">v8 — Bog Stalker fix: торс и руки описаны раздельно ('short squat torso' vs 'disproportionately long dangling arms') — теперь форма сменилась и у монстра</p>
    <div class="grid">
      {paint_cards_v8}
    </div>
  </section>

  <section>
    <p class="section-label">v7 — новый seed + cfg 1.6 + усиленный body-shape промт: форма НАКОНЕЦ сменилась (Merchant/Frost Wolf хорошо, Bog Stalker слабо)</p>
    <div class="grid">
      {paint_cards_v7}
    </div>
  </section>

  <section>
    <p class="section-label">v6 — + "anime" в общем стиле (снято ограничение "not anime/not chibi") — рисовка не сдвинулась в аниме, только поза чуть другая</p>
    <div class="grid">
      {paint_cards_v6}
    </div>
  </section>

  <section>
    <p class="section-label">v5 — + pixar, clash of clans в негативе — визуально неотличимо от v4 (ещё одно подтверждение cfg=1.0 эффекта)</p>
    <div class="grid">
      {paint_cards_v5}
    </div>
  </section>

  <section>
    <p class="section-label">v4 — конкурирующие стилевые якоря убраны, оставлен только Lineage II (эффект почти нулевой — см. заметки: cfg=1.0 + фиксированный seed)</p>
    <div class="grid">
      {paint_cards_v4}
    </div>
  </section>

  <section>
    <p class="section-label">v3 — + Lineage II reference, costume-акцент убран (силуэт монстра/животного восстановлен)</p>
    <div class="grid">
      {paint_cards_v3}
    </div>
  </section>

  <section>
    <p class="section-label">v2 — + Lineage II reference + ornate ceremonial costume (сломало силуэт монстра/животного — см. заметки)</p>
    <div class="grid">
      {paint_cards_v2}
    </div>
  </section>

  <section>
    <p class="section-label">v1 — painterly game splash-icon art (bold brushwork, слегка увеличенная голова, rim light)</p>
    <div class="grid">
      {paint_cards_v1}
    </div>
  </section>

  <section>
    <p class="section-label">Архив: anime video game character art (с чуть увеличенной головой)</p>
    <div class="grid">
      {anime_cards_v1}
    </div>
  </section>

  <section>
    <p class="section-label">Архив: гравюра v1 — базовый стиль (Merchant вышел заметно проще остальных)</p>
    <div class="grid">
      {cross_cards_v1}
    </div>
  </section>

  <section>
    <p class="section-label">Архив: гравюра v2 — общая стилевая часть усилена (dense intricate crosshatching)</p>
    <div class="grid">
      {cross_cards_v2}
    </div>
  </section>

  <section>
    <p class="section-label">Архив: гравюра v3 — + naturalistic eyes / no cartoon dot eyes</p>
    <div class="grid">
      {cross_cards_v3}
    </div>
  </section>
</div>
"""

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"wrote {OUT_PATH} ({os.path.getsize(OUT_PATH)} bytes)")


if __name__ == "__main__":
    main()
