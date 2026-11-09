// contract.*: cross-check of the map against the server's game-data snapshot (server/src/Data/config/*.json). OPTIONAL:
// only runs with --config <dir>; without it the checks are skipped and listed as skipped. The snapshot is a synced
// copy of the Google Sheet and may lag it.
//
// What the server does with a missing name (the severities follow it):
//   - NPC `Params.SpawnPoint` / `Params.Job.WorkZone` that does not exist: THROWS at startup / spawn  -> error
//   - POI spawner, resource node, zone-shaped trigger with a missing zone: warns and skips the row    -> error (the row is dead)
//   - point-shaped trigger / fixture with a missing point: silent no-op / warning                     -> error (the row is dead)
//   - Civilian / Merchant without SpawnPoint and without "<Name> Home": stands at Spawn                -> warn

import path from 'node:path';
import { readTextIfExists, parseJsonText } from '../../kernel/fsStore.js';
import { HOME_KIND, HOME_SUFFIX, isHomeName, npcOfHomeName } from '../../kernel/contract.js';
import { makeFinding, q } from '../report.js';
import { subjectOf } from './util.js';

export const CONFIG_FILES = Object.freeze(['npcs', 'poispawners', 'resourcenodes', 'triggers']);

/** TriggerSubType ordinals that resolve by ZONE name (DamageOverTime, SlowMovement, WindZone, ZoneEnter, ZoneTrigger, BuffZone). */
export const ZONE_SHAPED_SUBTYPES = Object.freeze([0, 1, 2, 5, 7, 12]);

/** NpcKind ordinals that stand at "<Name> Home" (Civilian, Merchant). */
const HOME_KINDS = [1, 2];

/**
 * Reads the four config files of a server config directory.
 * @param {string} dir
 * @returns {{ dir: string, files: Record<string, object[]>, errors: Array<{ file: string, message: string }> }}
 */
export function loadServerConfig(dir) {
  const files = {};
  const errors = [];
  let found = 0;
  for (const name of CONFIG_FILES) {
    const file = path.join(dir, `${name}.json`);
    const text = readTextIfExists(file);
    if (text === null) {
      files[name] = [];
      continue;
    }
    found++;
    try {
      const json = parseJsonText(text);
      if (!Array.isArray(json)) throw new Error('expected a JSON array of rows');
      files[name] = json;
    } catch (err) {
      files[name] = [];
      errors.push({ file: `${name}.json`, message: err.message });
    }
  }
  if (found === 0) errors.push({ file: dir, message: `none of ${CONFIG_FILES.map((n) => `${n}.json`).join(', ')} found in this directory` });
  return { dir, files, errors };
}

/**
 * The rows that concern one map, and the names they reference.
 * @param {ReturnType<typeof loadServerConfig>} config
 * @param {string} mapId
 */
export function configRefs(config, mapId) {
  const mine = (rows) => (rows ?? []).filter((r) => r && r.LocationMapId === mapId);
  const refs = {
    zones: new Set(),
    points: new Set(),
    zoneSlots: new Map(),
    npcs: mine(config.files.npcs),
    poi: mine(config.files.poispawners),
    resources: mine(config.files.resourcenodes),
    triggers: mine(config.files.triggers),
  };
  const slots = (zone, n) => refs.zoneSlots.set(zone, (refs.zoneSlots.get(zone) ?? 0) + Math.max(0, Number(n) || 0));
  for (const r of refs.poi) {
    if (typeof r.ZoneName !== 'string') continue;
    refs.zones.add(r.ZoneName);
    const p = r.Params ?? {};
    slots(r.ZoneName, r.Kind === 1 ? p.PackSize : r.Kind === 2 ? (p.GuardCount ?? 0) + 1 : p.Population);
  }
  for (const r of refs.resources) {
    if (typeof r.ZoneName !== 'string') continue;
    refs.zones.add(r.ZoneName);
    slots(r.ZoneName, r.Population);
  }
  for (const r of refs.triggers) {
    if (typeof r.ZoneName !== 'string') continue;
    (ZONE_SHAPED_SUBTYPES.includes(r.SubType) ? refs.zones : refs.points).add(r.ZoneName);
  }
  for (const r of refs.npcs) {
    const params = r.Params ?? {};
    if (typeof params.SpawnPoint === 'string' && params.SpawnPoint.trim() !== '') refs.points.add(params.SpawnPoint);
    const work = params.Job?.WorkZone;
    if (typeof work === 'string' && work.trim() !== '') refs.zones.add(work);
  }
  return refs;
}

const zoneNames = (ctx) => new Set(ctx.model.zones.map((z) => z.name).filter((n) => typeof n === 'string' && n !== ''));
const pointNames = (ctx) => new Set(ctx.model.points.map((p) => p.name).filter((n) => typeof n === 'string' && n !== ''));
const rowLabel = (file, r) => `${file} row ${r.Id ?? r.TemplateId ?? '?'}${r.Name ? ` (${q(r.Name)})` : ''}`;

export const checks = [
  {
    id: 'contract.config_unreadable',
    run(ctx, opts) {
      const config = opts.config;
      if (!config) return [];
      return config.errors.map((e) => makeFinding('contract.config_unreadable', `server config ${e.file}: ${e.message}`, { subject: { kind: 'file', name: e.file }, data: { dir: path.basename(config.dir) } }));
    },
  },
  {
    id: 'contract.zone_ref_missing',
    run(ctx, opts) {
      const refs = opts.configRefs;
      if (!refs) return [];
      const have = zoneNames(ctx);
      const out = [];
      const test = (file, rows, zoneShapedOnly) => {
        for (const r of rows) {
          if (typeof r.ZoneName !== 'string' || r.ZoneName === '') continue;
          if (zoneShapedOnly && !ZONE_SHAPED_SUBTYPES.includes(r.SubType)) continue;
          if (!have.has(r.ZoneName)) {
            out.push(
              makeFinding('contract.zone_ref_missing', `${rowLabel(file, r)} references zone ${q(r.ZoneName)} but the map has no zone with that exact name (the server skips the row)`, {
                subject: { kind: 'zone', name: r.ZoneName },
                data: { file, row: r.Id ?? r.TemplateId ?? null },
                suggest: { text: `add a zone named exactly "${r.ZoneName}" or fix the row in the Google Sheet` },
              }),
            );
          }
        }
      };
      test('poispawners', refs.poi, false);
      test('resourcenodes', refs.resources, false);
      test('triggers', refs.triggers, true);
      return out;
    },
  },
  {
    id: 'contract.work_zone_missing',
    run(ctx, opts) {
      const refs = opts.configRefs;
      if (!refs) return [];
      const have = zoneNames(ctx);
      const out = [];
      for (const r of refs.npcs) {
        const work = r.Params?.Job?.WorkZone;
        if (typeof work !== 'string' || work.trim() === '' || have.has(work)) continue;
        out.push(
          makeFinding('contract.work_zone_missing', `${rowLabel('npcs', r)} has Job.WorkZone ${q(work)} but the map has no such zone: the server THROWS when it spawns this NPC`, {
            subject: { kind: 'zone', name: work },
            data: { npc: r.Name ?? null },
            suggest: { text: `add a zone named exactly "${work}"` },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'contract.spawn_point_missing',
    run(ctx, opts) {
      const refs = opts.configRefs;
      if (!refs) return [];
      const have = pointNames(ctx);
      const out = [];
      for (const r of refs.npcs) {
        const sp = r.Params?.SpawnPoint;
        if (typeof sp !== 'string' || sp.trim() === '' || have.has(sp)) continue;
        out.push(
          makeFinding('contract.spawn_point_missing', `${rowLabel('npcs', r)} has SpawnPoint ${q(sp)} but the map has no such point: the server THROWS when it spawns this NPC`, {
            subject: { kind: 'point', name: sp },
            data: { npc: r.Name ?? null },
            suggest: { text: `add a point named exactly "${sp}"` },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'contract.point_ref_missing',
    run(ctx, opts) {
      const refs = opts.configRefs;
      if (!refs) return [];
      const have = pointNames(ctx);
      const out = [];
      for (const r of refs.triggers) {
        if (typeof r.ZoneName !== 'string' || r.ZoneName === '' || ZONE_SHAPED_SUBTYPES.includes(r.SubType) || have.has(r.ZoneName)) continue;
        out.push(
          makeFinding('contract.point_ref_missing', `${rowLabel('triggers', r)} references point ${q(r.ZoneName)} but the map has no point with that exact name (the row is a no-op)`, {
            subject: { kind: 'point', name: r.ZoneName },
            data: { subType: r.SubType },
            suggest: { text: `add a point named exactly "${r.ZoneName}"` },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'contract.npc_home_missing',
    run(ctx, opts) {
      const refs = opts.configRefs;
      if (!refs) return [];
      const have = pointNames(ctx);
      const out = [];
      for (const r of refs.npcs) {
        const params = r.Params ?? {};
        if (!HOME_KINDS.includes(params.Kind) || typeof r.Name !== 'string') continue;
        if (typeof params.SpawnPoint === 'string' && params.SpawnPoint.trim() !== '') continue;
        if (have.has(`${r.Name}${HOME_SUFFIX}`)) continue;
        out.push(
          makeFinding('contract.npc_home_missing', `${rowLabel('npcs', r)} has no SpawnPoint and the map has no point ${q(`${r.Name}${HOME_SUFFIX}`)}: it would stand at Spawn`, {
            subject: { kind: 'point', name: `${r.Name}${HOME_SUFFIX}` },
            suggest: { text: `add a "${HOME_KIND}" point named exactly "${r.Name}${HOME_SUFFIX}"` },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'contract.unused_zone',
    run(ctx, opts) {
      const refs = opts.configRefs;
      if (!refs) return [];
      const out = [];
      ctx.model.zones.forEach((z, index) => {
        if (typeof z.name === 'string' && z.name !== '' && !refs.zones.has(z.name)) {
          out.push(makeFinding('contract.unused_zone', `zone ${q(z.name)} is not referenced by any config row for this map`, { subject: subjectOf('zone', z, index), location: z.points?.length ? { x: z.points[0].x, y: z.points[0].y } : null }));
        }
      });
      return out;
    },
  },
  {
    id: 'contract.orphan_home',
    run(ctx, opts) {
      const refs = opts.configRefs;
      if (!refs) return [];
      const npcs = new Set(refs.npcs.map((r) => r.Name));
      const out = [];
      ctx.model.points.forEach((p, index) => {
        const npc = npcOfHomeName(p.name);
        if (npc === null || !isHomeName(p.name) || npcs.has(npc)) return;
        out.push(makeFinding('contract.orphan_home', `point ${q(p.name)} has no NPC named ${q(npc)} in the config for this map`, { subject: subjectOf('point', p, index), location: { x: p.x, y: p.y } }));
      });
      return out;
    },
  },
];
