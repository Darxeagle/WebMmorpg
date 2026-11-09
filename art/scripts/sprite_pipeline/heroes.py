"""import-heroes: copy the 28 RpgGodot hero sheets (READ-ONLY source, 17 MB) into art/sprites/sources/heroes/ with a provenance record.

The table is design report 01 table 1.1: 27 sheets are byte-identical copies of MergeBattler NewHeroes2 files (hashed against them by the audit), plague_doctor is
generated (OpenAI image-edit in RpgGodot tools/sheet_gen). The rights statement is the user's (2026-10-17). Copy, never move: RpgGodot stays untouched.
"""
import datetime
import shutil
from pathlib import Path

from .util import SpriteError, sha256_file, write_json

DEFAULT_SRC = Path(r'C:\Projects\RpgGodot\art\heroes')
RPGGODOT_ROOT_NAME = 'RpgGodot'
RIGHTS = ("User statement (2026-10-17): these sheets are mine and may be used directly. For the record: the audit (design report 01) found MergeBattler commit authors "
          "other than the user and no licence file next to the hero sheets; the decision to use them is the user's.")

# (sprite key = file stem minus _1, hero id, name, MergeBattler NewHeroes2 source (without .png) or None for the generated one, PNG bytes per the audit)
HEROES = [
    ('human_warrior', 'warlord', 'Warlord', 'Human-Warrior/human_warrior_1', 557365),
    ('orc_warrior', 'berserker', 'Berserker', 'Orc-Warrior/orc_warrior_1', 673435),
    ('elf_warrior', 'bladedancer', 'Bladedancer', 'Elf-Warrior/elf_warrior_1', 518395),
    ('human_ranger', 'gunner', 'Gunner', 'Human-Gunner/human_ranger_1', 431300),
    ('orc_ranger', 'headhunter', 'Headhunter', 'Orc-Ranger/orc_ranger_1', 597641),
    ('elf_ranger', 'sentinel', 'Sentinel', 'Elf-Ranger/elf_ranger_1', 556892),
    ('human_mage', 'sorcerer', 'Sorcerer', 'Human-Mage/human_mage_1', 439076),
    ('elf_mage', 'spellsinger', 'Spellsinger', 'Elf-Mage/elf_mage_1', 519874),
    ('orc_mage', 'shaman', 'Shaman', 'Orc-Mage/orc_mage_1', 481220),
    ('scarlet_duelist', 'duelist', 'Scarlet Duelist', 'Human-Gunner/human_ranger_2', 489509),
    ('prism_seer', 'prism_seer', 'Prism Seer', 'Elf-Mage/elf_mage_2', 608567),
    ('winter_sage', 'winter_sage', 'Winter Sage', 'Elf-Mage/elf_mage_3', 778416),
    ('zephyr_archer', 'zephyr_archer', 'Zephyr Archer', 'Elf-Ranger/elf_ranger_2', 579740),
    ('moonhunter', 'moonhunter', 'Moonhunter', 'Elf-Ranger/elf_ranger_3', 816807),
    ('tempest_blade', 'tempest_blade', 'Tempest Blade', 'Elf-Warrior/elf_warrior_2', 598717),
    ('sky_valkyrie', 'sky_valkyrie', 'Sky Valkyrie', 'Elf-Warrior/elf_warrior_3', 866970),
    ('bounty_hunter', 'bounty_hunter', 'Bounty Hunter', 'Human-Gunner/human_ranger_3', 637577),
    ('ember_scholar', 'ember_scholar', 'Ember Scholar', 'Human-Mage/human_mage_2', 449216),
    ('archivist', 'archivist', 'Archivist', 'Human-Mage/human_mage_3', 638566),
    ('crimson_legionnaire', 'crimson_legionnaire', 'Crimson Legionnaire', 'Human-Warrior/human_warrior_2', 884117),
    ('sun_paladin', 'sun_paladin', 'Sun Paladin', 'Human-Warrior/human_warrior_3', 946257),
    ('hexmother', 'hexmother', 'Hexmother', 'Orc-Mage/orc_mage_2', 536109),
    ('jade_weaver', 'jade_weaver', 'Jade Weaver', 'Orc-Mage/orc_mage_3', 618922),
    ('hatchet_raider', 'hatchet_raider', 'Hatchet Raider', 'Orc-Ranger/orc_ranger_2', 636713),
    ('thunder_stalker', 'thunder_stalker', 'Thunder Stalker', 'Orc-Ranger/orc_ranger_3', 729995),
    ('warbringer', 'warbringer', 'Warbringer', 'Orc-Warrior/orc_warrior_2', 709558),
    ('bloodchief', 'bloodchief', 'Bloodchief', 'Orc-Warrior/orc_warrior_3', 876105),
    ('plague_doctor', 'plague_doctor', 'Plague Doctor', None, 683516),
]
ORIGIN_MERGEBATTLER = "MergeBattler NewHeroes2/%s.png: byte-identical copy (verified by hashing in the audit, design report 01 table 1.1)"
ORIGIN_GENERATED = ("generated, not a MergeBattler file: OpenAI gpt-image-2.5-flare image-edit run by RpgGodot tools/sheet_gen on a magenta key, with sun_paladin_1 and "
                    "winter_sage_1 shown as style references (so derived in style from MergeBattler art)")


def sheet_file(sprite_key):
    return '%s_1.png' % sprite_key


def plan(src_dir=DEFAULT_SRC):
    """One dict per hero: file, src path, whether it exists, its size, the audit's size, origin text. No file is touched."""
    src = Path(src_dir)
    out = []
    for key, hero, name, mb, audit_size in HEROES:
        p = src / sheet_file(key)
        out.append({'file': sheet_file(key), 'src': p, 'exists': p.is_file(), 'size': p.stat().st_size if p.is_file() else None, 'audit_size': audit_size,
                    'hero': hero, 'name': name, 'mergebattler_source': mb, 'origin': (ORIGIN_MERGEBATTLER % mb) if mb else ORIGIN_GENERATED})
    return out


def import_heroes(src_dir=DEFAULT_SRC, dest_dir=None, dry_run=False, today=None):
    """Copy the sheets and write provenance.json next to them. Returns {'files': [plan rows], 'copied': n, 'provenance': path or None}.
    Raises SpriteError when a source sheet is missing (nothing is written in that case)."""
    rows = plan(src_dir)
    missing = [r['file'] for r in rows if not r['exists']]
    if missing:
        raise SpriteError('%d hero sheet(s) missing in %s: %s' % (len(missing), src_dir, ', '.join(missing[:5])))
    if dry_run:
        return {'files': rows, 'copied': 0, 'provenance': None}
    dest = Path(dest_dir)
    dest.mkdir(parents=True, exist_ok=True)
    records = []
    for r in rows:
        target = dest / r['file']
        shutil.copyfile(r['src'], target)
        digest = sha256_file(r['src'])
        if sha256_file(target) != digest:
            raise SpriteError('copy of %s does not match its source' % r['file'])
        records.append({'file': r['file'], 'sha256': digest, 'size': r['size'], 'size_matches_audit': r['size'] == r['audit_size'], 'rpggodot_path': 'art/heroes/' + r['file'],
                        'hero': r['hero'], 'name': r['name'], 'mergebattler_source': r['mergebattler_source'], 'origin': r['origin']})
    prov = {'schema': 1, 'date': today or datetime.date.today().isoformat(), 'source_dir': str(Path(src_dir)), 'source_repo': RPGGODOT_ROOT_NAME,
            'copied_by': 'sprite_pipeline import-heroes (copy, never move; the source repo is read-only)', 'rights': RIGHTS, 'files': records}
    write_json(dest / 'provenance.json', prov)
    return {'files': rows, 'copied': len(rows), 'provenance': dest / 'provenance.json'}
