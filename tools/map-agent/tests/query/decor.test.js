// query decor: the types an agent may place (public data only), how this map uses them; query at / list / summary report decor objects.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { decor as queryDecor, DECOR_NOTES } from '../../lib/query/decor.js';
import { runQuery, QUERY_WHATS } from '../../lib/query/run.js';
import { contextFor } from '../../lib/validation/context.js';
import { AgentError } from '../../lib/kernel/errors.js';
import { cleanModel, territoryOf } from '../validation/helpers.js';
import { fixtureDecor, decorObject, decorJson, writeDecorRegistry } from '../helpers/decorRegistry.js';
import { makeCli } from '../helpers/cli.js';
import { tempRoots, tempDir } from '../helpers/tmp.js';

const reg = fixtureDecor();
const ctxOf = (...objects) => contextFor(cleanModel((m) => m.decor.push(...objects)), territoryOf(), { mapId: 'demo', decorRegistry: reg });

describe('query decor', () => {
  it('is one of the query subcommands', () => {
    expect(QUERY_WHATS).toContain('decor');
  });

  it('lists groups -> types with label, description, base colour, what they block, the footprint size and how often this map uses them', () => {
    const res = queryDecor(ctxOf(decorObject('haystack', 1000, 1000), decorObject('haystack', 1100, 1000), decorObject('bush', 0, 500)), { registry: reg });
    expect(res.version).toBe(1);
    expect(res.counts).toEqual({ groups: 4, types: 7 });
    expect(res.groups.map((g) => g.id)).toEqual(['bush', 'farm', 'sign', 'firewood']);
    const farm = res.groups[1];
    expect(farm.types[0]).toEqual({
      id: 'haystack',
      label: 'Haystack',
      description: 'Tall stack of hay with a defined base. Solid; blocks walking and shots. Field edges and farm yards.',
      color: '#c8a24a',
      passable: false,
      shootThrough: false,
      blocks: 'blocks walking and shots',
      footprint: { shape: 'ellipse', width: 64, depth: 32 },
      here: 2,
    });
    expect(farm.types[1].footprint).toEqual({ shape: 'rect', width: 58, depth: 42 });
    expect(res.groups[2].types[0]).toMatchObject({ id: 'signpost', blocks: 'blocks walking, shots pass' });
    expect(res.groups[0].types[0]).toMatchObject({ id: 'bush', blocks: 'walk-through, shots pass' });
    expect(res.usage).toEqual({ decor: 3, stopWalking: 2, unknown: [] });
  });

  it('the compact lines carry id, label, colour, what it blocks, footprint and description; the notes explain the system', () => {
    const res = queryDecor(ctxOf(decorObject('bush', 0, 0)), { registry: reg });
    expect(res.lines[0]).toBe('bush > bush  Bush  #5a6741  walk-through, shots pass  ellipse 32x16  (1 here)  Round leafy bush, knee high. A walk-through accent for meadows and edges.');
    expect(res.lines).toHaveLength(7);
    expect(res.notes).toEqual([...DECOR_NOTES]);
    expect(res.notes.join(' ')).toMatch(/decor\.add/);
    expect(res.notes.join(' ')).toMatch(/0\.6 to 1\.6/);
  });

  it('counts the props whose type is not in the registry, and stopWalking follows the instance flags', () => {
    const res = queryDecor(ctxOf(decorObject('oak', 5, 5), decorObject('oak', 6, 6), decorObject('bush', 0, 0, { passable: false }), decorObject('haystack', 9, 9, { passable: true })), { registry: reg });
    expect(res.usage.unknown).toEqual([{ type: 'oak', objects: 2 }]);
    expect(res.usage.stopWalking).toBe(1); // the bush made solid; the haystack made walk-through
  });

  it('never carries anything beyond the public fields (nothing of a file but id, label, description, colour, flags, footprint)', () => {
    const json = decorJson();
    json.groups[0].types[0].spriteFile = 'bush.png';
    json.groups[0].types[0].extra = { a: 1 };
    const res = queryDecor(ctxOf(), { registry: fixtureDecor(json) });
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/spriteFile|bush\.png|"extra"/);
    expect(Object.keys(res.groups[0].types[0]).sort()).toEqual(['blocks', 'color', 'description', 'footprint', 'here', 'id', 'label', 'passable', 'shootThrough']);
  });

  it('QRY-006 when the registry cannot be read', () => {
    const err = (() => {
      try {
        queryDecor(ctxOf(), { registry: path.join(tempDir(), 'none.json') });
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(err).toBeInstanceOf(AgentError);
    expect(err.code).toBe('QRY-006');
    expect(err.hint).toContain('MAP_AGENT_DECOR');
  });

  it('the one-line summary of runQuery names the type ids and the usage', () => {
    const out = runQuery(ctxOf(decorObject('oak', 1, 1)), 'decor', { decor: reg });
    expect(out.summary).toMatchObject({ what: 'decor', groups: 4, types: 7, used: 1, stopWalking: 0, unknown: ['oak x1'] });
    expect(out.summary.ids).toEqual(['bush', 'haystack', 'hay_bales', 'signpost', 'signboard', 'woodpile', 'log_pile']);
  });
});

describe('query at, list, summary with decor', () => {
  const ctx = () => ctxOf(decorObject('haystack', 1000, 1000, { color: '#b78c52', scale: 1.2 }), decorObject('bush', 1100, 1000), decorObject('signpost', -1200, -1200));

  it('at: the props whose footprint holds the position, then the ones within `radius` by their foot point', () => {
    const out = runQuery(ctx(), 'at', { x: 1010, y: 1005, r: 120 }).result;
    expect(out.decor).toHaveLength(1);
    expect(out.decor[0]).toMatchObject({ type: 'haystack', scale: 1.2, stopsWalking: true, stopsShots: true, x: 1000, y: 1000 });
    expect(out.decorNear.map((d) => d.type)).toEqual(['bush']);
    expect(out.decorNear[0].distance).toBeCloseTo(90, 0);
    const far = runQuery(ctx(), 'at', { x: 0, y: 0 }).result;
    expect(far.decor).toEqual([]);
    expect(far.decorNear).toEqual([]);
  });

  it('a map without decor answers `at` exactly as before (no decor keys)', () => {
    const plain = contextFor(cleanModel(), territoryOf(), { mapId: 'demo' });
    const out = runQuery(plain, 'at', { x: 0, y: 0 }).result;
    expect('decor' in out).toBe(false);
    expect('decorNear' in out).toBe(false);
  });

  it('list --kind decor: id, kind, type and whatever the object sets, with its position as bbox; counts have a decor key only when there is some', () => {
    const out = runQuery(ctx(), 'list', { kind: 'decor' }).result;
    expect(out.total).toBe(3);
    expect(out.items[0]).toMatchObject({ kind: 'decor', type: 'haystack', color: '#b78c52', scale: 1.2, bbox: { minX: 1000, minY: 1000, maxX: 1000, maxY: 1000 } });
    expect(out.items[1]).toEqual(expect.objectContaining({ type: 'bush' }));
    expect(out.counts.decor).toBe(3);
    expect(out.facets.decorTypes).toEqual({ bush: 1, haystack: 1, signpost: 1 });
    const none = runQuery(contextFor(cleanModel(), territoryOf(), { mapId: 'demo' }), 'list', { kind: 'all' }).result;
    expect('decor' in none.counts).toBe(false);
    expect('decorTypes' in none.facets).toBe(false);
  });

  it('summary counts decor by type; the obstacle cover is what stops walking (a haystack counts, a bush does not)', () => {
    const withStack = runQuery(ctx(), 'summary').result;
    expect(withStack.counts.decor).toBe(3);
    expect(withStack.kinds.decor).toEqual({ bush: 1, haystack: 1, signpost: 1 });
    const plain = runQuery(contextFor(cleanModel(), territoryOf(), { mapId: 'demo' }), 'summary').result;
    expect(withStack.obstacles.area).toBeGreaterThan(plain.obstacles.area);
    expect('decor' in plain.counts).toBe(false);
  });

  it('nearest finds decor like any other kind', () => {
    const out = runQuery(ctx(), 'nearest', { x: 1090, y: 1000, kind: 'decor', limit: 2 }).result;
    expect(out.results.map((r) => r.kind)).toEqual(['decor', 'decor']);
    expect(out.results[0].distance).toBeLessThan(out.results[1].distance);
  });

  it('los: a solid prop stops shots between two points, a signpost does not (it stops walking only)', () => {
    const line = (obj) => runQuery(ctxOf(obj), 'los', { x: 900, y: 1000, x2: 1100, y2: 1000 }).result;
    expect(line(decorObject('haystack', 1000, 1000))).toMatchObject({ sightClear: false });
    expect(line(decorObject('signpost', 1000, 1000))).toMatchObject({ sightClear: true, movementClear: false });
    expect(line(decorObject('bush', 1000, 1000))).toMatchObject({ sightClear: true, movementClear: true });
  });
});

describe('through the command', () => {
  async function setup(withRegistry = true) {
    const dirs = tempRoots();
    if (withRegistry) writeDecorRegistry(dirs.shared);
    // Without a shared registry the documented fallback finds the real shared/maps/decor_registry.json of the repo, so the "none" case points the env at a file that is not there.
    const cli = await makeCli(dirs, withRegistry ? {} : { env: { MAP_AGENT_DECOR: path.join(dirs.shared, 'no-such-registry.json') } });
    expect((await cli('init', 'demo', '--territory', 'rect:4000x4000')).exitCode).toBe(0);
    return { dirs, cli };
  }

  it('query demo decor reads <shared>/decor_registry.json, a map without decor included', async () => {
    const { cli } = await setup();
    const res = await cli('query', 'demo', 'decor');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(res.envelope.result.what).toBe('decor');
    expect(res.envelope.result.counts.types).toBe(7);
    expect(res.envelope.result.usage).toEqual({ decor: 0, stopWalking: 0, unknown: [] });
    expect(res.envelope.result.summary.ids).toContain('hay_bales');
  });

  it('is an error (QRY-006) without a registry, and does not touch the working copy', async () => {
    const { cli, dirs } = await setup(false);
    const before = fs.readFileSync(path.join(dirs.root, 'demo', 'map.json'), 'utf8');
    const res = await cli('query', 'demo', 'decor');
    expect(res.exitCode).not.toBe(0);
    expect(res.envelope.diagnostics.find((d) => d.level === 'error').code).toBe('QRY-006');
    expect(fs.readFileSync(path.join(dirs.root, 'demo', 'map.json'), 'utf8')).toBe(before);
  });

  it('help lists decor among the query subjects', async () => {
    const { cli } = await setup();
    const res = await cli('help', 'query');
    expect(JSON.stringify(res.envelope)).toContain('decor');
  });
});
