// contract.*: optional cross-check against the server's config snapshot (--config <dir>). Skipped and listed when absent.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { clearContextCache } from '../../lib/validation/context.js';
import { loadServerConfig, configRefs, ZONE_SHAPED_SUBTYPES } from '../../lib/validation/checks/contract.js';
import { tempDir } from '../helpers/tmp.js';
import { cleanModel, validate, only, square } from './helpers.js';

beforeEach(() => clearContextCache());

/** Writes a config dir; each key is a file name (without .json) and the value its rows. */
function configDir(files) {
  const dir = tempDir('map-agent-config-');
  for (const [name, rows] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${name}.json`), typeof rows === 'string' ? rows : JSON.stringify(rows));
  return dir;
}

/** Config rows that are all consistent with the clean baseline (zone "Camp A", point "Elder Maren Home"). */
const GOOD = () => ({
  npcs: [{ TemplateId: 5, Name: 'Elder Maren', LocationMapId: 'demo', Params: { Kind: 1, SpawnPoint: null, Job: { WorkZone: 'Camp A' } } }],
  poispawners: [{ Id: 1, LocationMapId: 'demo', ZoneName: 'Camp A', Kind: 0, TemplateId: 2, Params: { Population: 6 } }],
  resourcenodes: [{ TemplateId: 1, Name: 'Tree', LocationMapId: 'demo', ZoneName: 'Camp A', Population: 3 }],
  triggers: [
    { TemplateId: 1, Name: 'Fire', LocationMapId: 'demo', ZoneName: 'Camp A', SubType: 0, TriggerType: 0 },
    { TemplateId: 2, Name: 'Bell', LocationMapId: 'demo', ZoneName: 'Elder Maren Home', SubType: 6, TriggerType: 1 },
  ],
});

const withConfig = (rows, model = cleanModel(), options = {}) => validate(model, { config: configDir(rows), ...options });

describe('contract checks are optional', () => {
  it('without --config they are skipped and listed as skipped', () => {
    const res = validate(cleanModel());
    const skipped = res.report.checksSkipped.filter((s) => s.id.startsWith('contract.'));
    expect(skipped.map((s) => s.id)).toEqual(expect.arrayContaining(['contract.zone_ref_missing', 'contract.work_zone_missing', 'contract.spawn_point_missing', 'contract.point_ref_missing', 'contract.npc_home_missing', 'contract.unused_zone', 'contract.orphan_home', 'contract.config_unreadable']));
    expect(skipped.every((s) => s.reason === 'no --config')).toBe(true);
    expect(res.report.inputs.config).toBeNull();
  });

  it('a consistent config is silent and the checks ran', () => {
    const res = withConfig(GOOD());
    expect(res.findings.filter((f) => f.id.startsWith('contract.'))).toEqual([]);
    expect(res.report.checksRun).toEqual(expect.arrayContaining(['contract.zone_ref_missing', 'contract.work_zone_missing']));
    expect(res.report.inputs.config).toBeTruthy();
    expect(res.report.ok).toBe(true);
  });
});

describe('one failing fixture per contract check', () => {
  it('contract.zone_ref_missing: spawner, resource node and zone-shaped trigger rows must name an existing zone', () => {
    const rows = GOOD();
    rows.poispawners.push({ Id: 2, LocationMapId: 'demo', ZoneName: 'Gone Zone', Kind: 0, Params: { Population: 3 } });
    rows.resourcenodes.push({ TemplateId: 2, Name: 'Ore', LocationMapId: 'demo', ZoneName: 'Gone Zone 2', Population: 1 });
    rows.triggers.push({ TemplateId: 3, Name: 'Wind', LocationMapId: 'demo', ZoneName: 'Gone Zone 3', SubType: 2, TriggerType: 0 });
    const f = only(withConfig(rows), 'contract.zone_ref_missing');
    expect(f.map((x) => x.subject.name).sort()).toEqual(['Gone Zone', 'Gone Zone 2', 'Gone Zone 3']);
    expect(f.every((x) => x.severity === 'error')).toBe(true);
    expect(f[0].suggest.text).toContain('exactly');
  });

  it('contract.work_zone_missing: an NPC job zone the map lacks (the server throws)', () => {
    const rows = GOOD();
    rows.npcs.push({ TemplateId: 6, Name: 'Miner', LocationMapId: 'demo', Params: { Kind: 1, Job: { WorkZone: 'No Mine' } } });
    const [f] = only(withConfig(rows), 'contract.work_zone_missing');
    expect(f.message).toContain('THROWS');
    expect(f.subject.name).toBe('No Mine');
  });

  it('contract.spawn_point_missing: an NPC SpawnPoint the map lacks (the server throws)', () => {
    const rows = GOOD();
    rows.npcs.push({ TemplateId: 6, Name: 'Smith', LocationMapId: 'demo', Params: { Kind: 1, SpawnPoint: 'Smithy' } });
    const [f] = only(withConfig(rows), 'contract.spawn_point_missing');
    expect(f.subject).toMatchObject({ kind: 'point', name: 'Smithy' });
  });

  it('contract.point_ref_missing: a point-shaped trigger or fixture naming a point the map lacks', () => {
    const rows = GOOD();
    rows.triggers.push({ TemplateId: 3, Name: 'Lore', LocationMapId: 'demo', ZoneName: 'Old Stone', SubType: 9, TriggerType: 2 });
    const f = only(withConfig(rows), 'contract.point_ref_missing');
    expect(f.map((x) => x.subject.name)).toEqual(['Old Stone']);
    // zone-shaped sub types resolve against zones, never points
    for (const sub of ZONE_SHAPED_SUBTYPES) expect(sub).toBeGreaterThanOrEqual(0);
  });

  it('contract.npc_home_missing: a Civilian/Merchant with neither SpawnPoint nor "<Name> Home" falls back to Spawn', () => {
    const rows = GOOD();
    rows.npcs.push({ TemplateId: 6, Name: 'Smith', LocationMapId: 'demo', Params: { Kind: 1 } });
    rows.npcs.push({ TemplateId: 7, Name: 'Keltir', LocationMapId: 'demo', Params: { Kind: 0 } }); // monsters do not need a home
    rows.npcs.push({ TemplateId: 8, Name: 'Ferryman', LocationMapId: 'demo', Params: { Kind: 3 } }); // Kind 3 (the removed Teleporter) is not a home-needing kind
    const f = only(withConfig(rows), 'contract.npc_home_missing');
    expect(f.map((x) => x.subject.name)).toEqual(['Smith Home']);
    expect(f[0].severity).toBe('warn');
  });

  it('contract.unused_zone and contract.orphan_home are info', () => {
    const model = cleanModel((m) => { m.addZone(square(-1200, -1200, 100), 'Lonely', 'Camp'); m.addPoint({ x: 300, y: 300 }, 'Ghost Home', 'Home'); });
    const res = withConfig(GOOD(), model);
    expect(only(res, 'contract.unused_zone').map((f) => f.subject.name)).toEqual(['Lonely']);
    expect(only(res, 'contract.orphan_home').map((f) => f.subject.name)).toEqual(['Ghost Home']);
    expect(only(res, 'contract.unused_zone', 'contract.orphan_home').every((f) => f.severity === 'info')).toBe(true);
  });

  it('contract.config_unreadable: a corrupt file, an empty directory', () => {
    const broken = withConfig({ npcs: '{ not json', poispawners: [], resourcenodes: [], triggers: [] });
    expect(only(broken, 'contract.config_unreadable')[0]).toMatchObject({ severity: 'error', subject: { name: 'npcs.json' } });
    const notAnArray = withConfig({ npcs: '{"a":1}' });
    expect(only(notAnArray, 'contract.config_unreadable')[0].message).toContain('array');
    const empty = validate(cleanModel(), { config: tempDir('map-agent-empty-') });
    expect(only(empty, 'contract.config_unreadable')).toHaveLength(1);
    expect(empty.report.ok).toBe(false);
  });
});

describe('what the config adds to the other checks', () => {
  it('rows of other maps are ignored', () => {
    const rows = GOOD();
    rows.poispawners.push({ Id: 9, LocationMapId: 'elsewhere', ZoneName: 'Not Here', Kind: 0, Params: { Population: 1 } });
    expect(only(withConfig(rows), 'contract.zone_ref_missing')).toEqual([]);
  });

  it('a duplicate zone/point name that the game data references is an error, otherwise a warning', () => {
    const model = cleanModel((m) => { m.addZone(square(-1200, -1200, 100), 'Camp A', 'Camp'); m.addPoint({ x: 300, y: 300 }, 'Elder Maren Home', 'Home'); });
    const plain = validate(model);
    expect(only(plain, 'name.duplicate_zone', 'name.duplicate_point').map((f) => f.severity)).toEqual(['warn', 'warn']);
    const res = withConfig(GOOD(), model);
    expect(only(res, 'name.duplicate_zone')[0]).toMatchObject({ severity: 'error', data: { referenced: true } });
    expect(only(res, 'name.duplicate_zone')[0].message).toContain('references this name');
  });

  it('zone.free_room uses the slot count the config asks for', () => {
    const rows = GOOD();
    rows.poispawners = [{ Id: 1, LocationMapId: 'demo', ZoneName: 'Camp A', Kind: 0, Params: { Population: 600 } }];
    rows.resourcenodes = [];
    const f = only(withConfig(rows), 'zone.free_room');
    expect(f).toHaveLength(1);
    expect(f[0].data).toMatchObject({ needed: 600, fromConfig: true });
    expect(only(withConfig(GOOD()), 'zone.free_room')).toEqual([]);
  });

  it('loadServerConfig / configRefs: slots per kind, zone- vs point-shaped trigger names', () => {
    const dir = configDir({
      npcs: [],
      poispawners: [
        { Id: 1, LocationMapId: 'demo', ZoneName: 'Z', Kind: 0, Params: { Population: 4 } },
        { Id: 2, LocationMapId: 'demo', ZoneName: 'Z', Kind: 1, Params: { PackSize: 3 } },
        { Id: 3, LocationMapId: 'demo', ZoneName: 'B', Kind: 2, Params: { GuardCount: 2 } },
        { Id: 4, LocationMapId: 'demo', ZoneName: 'S', Kind: 3, Params: { Population: 5 } },
      ],
      resourcenodes: [{ TemplateId: 1, Name: 'T', LocationMapId: 'demo', ZoneName: 'Z', Population: 2 }],
      triggers: [{ TemplateId: 1, Name: 'a', LocationMapId: 'demo', ZoneName: 'ZoneT', SubType: 12 }, { TemplateId: 2, Name: 'b', LocationMapId: 'demo', ZoneName: 'PointT', SubType: 8 }],
    });
    const cfg = loadServerConfig(dir);
    expect(cfg.errors).toEqual([]);
    const refs = configRefs(cfg, 'demo');
    expect(Object.fromEntries(refs.zoneSlots)).toEqual({ Z: 4 + 3 + 2, B: 3, S: 5 });
    expect([...refs.zones].sort()).toEqual(['B', 'S', 'Z', 'ZoneT']);
    expect([...refs.points]).toEqual(['PointT']);
  });
});
