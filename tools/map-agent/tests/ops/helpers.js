// Helpers for the ops tests: a ready working copy driven through the real CLI runner, and a pure engine driver
// (prepareBatch + runBatch on a MapModel, no disk) for fast per-op tests.

import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { makeCli } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';
import { MapModel } from '../../lib/bridge/editorBridge.js';
import { Territory } from '../../lib/territory/Territory.js';
import { prepareBatch } from '../../lib/ops/batch.js';
import { runBatch } from '../../lib/ops/engine.js';
import { OpContext } from '../../lib/ops/context.js';
import { AliasTable } from '../../lib/ops/refs.js';
import { nameSets } from '../../lib/ops/guards.js';
import { parseMapText, serializeMap } from '../../lib/doc/serialize.js';
import { fixtureDecor, writeDecorRegistry } from '../helpers/decorRegistry.js';

/** A batch document for map "demo". */
export const batchOf = (ops, extra = {}) => ({ version: 1, map: 'demo', label: 'test batch', ops, ...extra });

/** Init a "demo" map with a rect territory and return a CLI bound to temp dirs. */
export async function setup({ territory = 'rect:4000x4000', id = 'demo', cliOpts } = {}) {
  const dirs = tempRoots();
  const cli = await makeCli(dirs, cliOpts);
  writeDecorRegistry(dirs.shared); // the public decor registry of this test world (the commands look for it in the shared dir)
  const init = await cli('init', id, '--territory', territory);
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  const work = path.join(dirs.root, id);
  const readMap = () => JSON.parse(fs.readFileSync(path.join(work, 'map.json'), 'utf8'));
  const mapText = () => fs.readFileSync(path.join(work, 'map.json'), 'utf8');
  const metaText = () => fs.readFileSync(path.join(work, 'meta.json'), 'utf8');
  let n = 0;
  /** Writes `batch` to a file and runs `apply <id> <file> ...flags`. */
  const apply = async (batch, ...flags) => {
    const file = path.join(dirs.base, `batch-${n++}.json`);
    fs.writeFileSync(file, JSON.stringify(batch));
    return cli('apply', id, file, ...flags);
  };
  /** Runs one op (or a list) as a batch; asserts nothing. */
  const applyOps = (ops, extra) => apply(batchOf(Array.isArray(ops) ? ops : [ops], extra));
  return { dirs, cli, id, work, readMap, mapText, metaText, apply, applyOps };
}

/** First error diagnostic of an envelope (for failure assertions). */
export const firstError = (envelope) => envelope.diagnostics.find((d) => d.level === 'error');
export const codes = (envelope) => envelope.diagnostics.map((d) => d.code);

/**
 * Pure driver: prepares and runs `ops` on a COPY of `model` (default: an empty MapModel) with a rect territory.
 * Returns the BatchOutcome; `outcome.model` is the canonical result, ready to be the `model` of the next call.
 * `header`: more batch header fields (label, prune ...); `rev`: the revision the apply would commit (stamped as genRev).
 * `decorRegistry`: the same for decor (default: the fixture of helpers/decorRegistry.js).
 */
export function engine(ops, { model: given = emptyModel(), territory = Territory.fromSpec('rect:4000x4000'), seed, policy, extras = {}, header: more = {}, rev = null, decorRegistry = fixtureDecor() } = {}) {
  const model = reload(given, extras); // like the apply command: the engine works on a copy, the caller's model stays as it was
  const header = {};
  if (seed !== undefined) header.seed = seed;
  if (policy !== undefined) header.territory = policy;
  Object.assign(header, more); // label, prune ...
  const prepared = prepareBatch(batchOf(ops, header), { expectedMap: 'demo' });
  expect(prepared.errors, 'batch must be valid').toEqual([]);
  expect(prepared.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
  return runBatch({ model, extras, territory, batch: prepared.batch, rev, decorRegistry });
}

export function emptyModel(padding = 10) {
  const m = new MapModel();
  m.mapId = 'demo';
  m.name = 'Demo';
  m.navMeshPadding = padding;
  return m;
}

/** Deep, fresh copy of a model through its canonical text (what a reload would give). */
export function reload(model, extras = {}) {
  return parseMapText(serializeMap(model, extras)).model;
}

export const ids = (shapes) => shapes.map((s) => s.id);
/** The canonical map text. The stored op parameters of the features (genParams, genBatchSeed) are left out: they differ with every batch seed by design and are tested on their own (roadCuts.test.js). */
export const text = (model, extras = {}) => serializeMap(model, extras).replace(/,\n\s*"genParams": [\s\S]*?(?=,\n\s*"genBatchSeed")/g, '').replace(/,\n\s*"genBatchSeed": \d+/g, '');

/** A bare OpContext on `model` for unit tests of resolvers (shape specs, selectors). */
export function makeCtx(model = emptyModel(), { territory = Territory.fromSpec('rect:4000x4000'), policy = 'warn', refs = new AliasTable(), index = 0, opName = 'test.op', seedKey = 'test' } = {}) {
  return new OpContext({ model, territory, policy, refs, index, opName, as: undefined, seedKey, baseNames: nameSets(model), confirm: false, decorRegistry: fixtureDecor() });
}

/** Runs fn and returns the AgentError it throws (fails the test when it does not throw). */
export function thrown(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected the call to throw');
}

/** Ops of a small but varied map: every shape kind, features with tags, a Spawn and a Home. */
export const richOps = (tagPrefix = '', nameSuffix = '') => [
  { op: 'colorZone.add', as: `${tagPrefix}wash`, shape: { type: 'territory' }, color: '#6f8a45', name: 'Ground wash' },
  { op: 'road.add', as: `${tagPrefix}road`, name: 'Main road', path: [[0, 1200], [200, 700], [100, 100], [-300, -250]], width: 44, color: '#b59b6a', smooth: true },
  { op: 'rect.add', as: `${tagPrefix}wall-a`, cx: 0, cy: -300, w: 200, h: 30, rot: 0, color: '#7b7468', kind: 'Wall', name: 'Wall A' },
  { op: 'rect.add', as: `${tagPrefix}wall-b`, cx: 400, cy: -300, w: 200, h: 30, rot: 10, color: '#7b7468', kind: 'Wall', name: 'Wall B' },
  { op: 'polygon.add', as: `${tagPrefix}rocks`, shape: { type: 'blob', cx: 600, cy: 300, rx: 140, ry: 90, roughness: 0.3, seed: 3 }, color: '#5b5750', kind: 'Cliff', name: 'Rocks' },
  { op: 'zone.add', as: `${tagPrefix}camp-a`, name: `Camp A${nameSuffix}`, shape: { type: 'regular', cx: -900, cy: 500, r: 200, sides: 8 } },
  { op: 'zone.add', as: `${tagPrefix}camp-b`, name: `Camp B${nameSuffix}`, shape: { type: 'regular', cx: 900, cy: 500, r: 200, sides: 8 } },
  { op: 'point.add', as: `${tagPrefix}gate`, name: `North Gate${nameSuffix}`, kind: 'Gate', at: [0, -320] },
  { op: 'point.add', as: `${tagPrefix}tower-1`, name: 'Tower', kind: 'Tower', at: [-120, -320] },
  { op: 'point.add', as: `${tagPrefix}tower-2`, name: 'Tower', kind: 'Tower', at: [120, -320] },
  { op: 'spawn.set', as: `${tagPrefix}spawn`, at: [0, 1200] },
  { op: 'home.set', as: `${tagPrefix}maren-home`, npc: `Elder Maren${nameSuffix}`, at: [150, 900] },
  { op: 'grid.add', as: `${tagPrefix}hut`, cx: 400, cy: 400, w: 100, h: 75, cellSize: 25, walls: [[0, 0], [0, 1], [0, 2], [0, 3], [2, 0], [2, 1], [2, 3]], name: 'Hut' },
];
export const RICH_OPS = richOps();

/** The rich map as a canonical MapModel (seed 1); a tag prefix / name suffix gives a variant that cannot clash with op examples. */
export function richModel(tagPrefix = '', nameSuffix = '') {
  const out = engine(richOps(tagPrefix, nameSuffix));
  expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
  return out.model;
}

/** Static validation of ops (what apply checks before running anything): { errors, diagnostics }. */
export function staticCheck(ops, extra = {}) {
  const prepared = prepareBatch(batchOf(ops, extra), { expectedMap: 'demo' });
  return { ok: prepared.ok, errors: prepared.errors, diagnostics: prepared.diagnostics };
}

/** Runs ops that must FAIL at run time; returns the error diagnostic. */
export function failure(ops, opts) {
  const out = engine(ops, opts);
  expect(out.ok, 'expected the batch to fail').toBe(false);
  const err = out.diagnostics.find((d) => d.level === 'error');
  expect(err).toBeDefined();
  return err;
}
