// The fake Godot of the tests: ONE place for the stub of bakeDeps (findGodot / needsImport / runGodot), the run results a stubbed Godot returns, and the bake manifest
// writer. The tests of the bake command, of publish and of preview --look parchment each decide what their stub DOES on a run; what a stubbed Godot looks like and
// what a bake on disk looks like is written here once (a change of the manifest shape is made here).

import fs from 'node:fs';
import path from 'node:path';
import { bakeDeps } from '../../lib/bake/godot.js';
import { bakeInputHash, lookBakeVersion } from '../../lib/bake/hash.js';

/** The tiles of a small bake: two in lod 0, one in lod 1. */
export const TILES_A = ['lod0/t_0_0.webp', 'lod0/t_1_0.webp', 'lod1/t_0_0.webp'];
/** The tiles of another bake (one lod 0 tile, one lod 2 tile). */
export const TILES_B = ['lod0/t_0_0.webp', 'lod2/t_0_0.webp'];

const run = (extra) => ({ code: 0, signal: null, timedOut: false, seconds: 0.2, tail: [], ...extra });
/** A run that exited 0. */
export const okRun = (tail = []) => run({ tail });
/** A run that exited with `code` (default 1). */
export const failedRun = (tail = [], code = 1) => run({ code, seconds: 0.1, tail });
/** A run that was killed on the timeout. */
export const timedOutRun = (tail = []) => run({ code: null, timedOut: true, seconds: 5, tail });
/** A run that could not start. */
export const unstartableRun = (error = 'ENOENT: spawn fake-godot') => run({ code: null, seconds: 0, tail: [], error });

/** The value of `--<name>=...` in an argument list, or undefined. */
export const argOf = (args, name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/**
 * Replaces bakeDeps.findGodot (a fake Godot, or none: `exe: null`), bakeDeps.needsImport (never needed) and bakeDeps.runGodot with `onRun(exe, args)`. The caller restores
 * bakeDeps (`const original = { ...bakeDeps }; afterEach(() => Object.assign(bakeDeps, original))`).
 * @param {(exe: string, args: string[]) => Promise<object>|object} onRun
 * @param {{ exe?: string|null, needsImport?: boolean }} [opts]
 */
export function installFakeGodot(onRun, { exe = 'fake-godot', needsImport = false } = {}) {
  bakeDeps.findGodot = () => (exe === null ? { exe: null, source: null, tried: ['--godot nope', 'godot on PATH'] } : { exe, source: 'param', tried: [`--godot ${exe}`] });
  bakeDeps.needsImport = () => needsImport;
  bakeDeps.runGodot = async (...a) => onRun(...a);
}

/**
 * Writes a bake into `dir`: the tile files and the manifest `<map>.bake.json` of the client file `clientText` (its hash at look version `version`).
 * @param {string} dir
 * @param {string} clientText the client file the bake is "made from"
 * @param {{ patch?: object, tiles?: boolean, version?: number, names?: string[], map?: string, bytes?: number, bakedAt?: string, tileText?: (name: string) => string }} [opts]
 *   `patch`: manifest fields to override; `tiles: false` writes the manifest only; `names`: tile paths (the first two are lod 0 when there are more than two lods' worth)
 * @returns {string} the manifest path
 */
export function writeBake(dir, clientText, { patch = {}, tiles = true, version = lookBakeVersion(), names = TILES_A, map = 'm', bytes = 12, bakedAt = '2026-10-23T10:00:00', tileText = () => 'webp' } = {}) {
  if (tiles) {
    for (const n of names) {
      fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
      fs.writeFileSync(path.join(dir, n), tileText(n));
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    version: 1, map, look_bake_version: version, input_hash: bakeInputHash(clientText, version), baked_at: bakedAt, bounds: [0, 0, 10, 10], tile: 512, bytes,
    lods: [{ px_per_unit: 1, rect: [0, 0, 1024, 512], cols: 2, rows: 1, tiles: names.slice(0, 2) }, { px_per_unit: 0.5, rect: [0, 0, 1024, 1024], cols: 1, rows: 1, tiles: names.slice(2) }].filter((l) => l.tiles.length > 0),
    ...patch,
  };
  const file = path.join(dir, `${map}.bake.json`);
  fs.writeFileSync(file, JSON.stringify(manifest));
  return file;
}
