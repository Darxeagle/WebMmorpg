// Where things live on disk: the work root (default tools/map-agent/work), the shared maps dir (default
// <repo>/shared/maps), and the fixed file layout inside one working copy.
//
//   <root>/<id>/
//     map.json        the map exactly as it will be published as <id>.json (MapModel schema + extras)
//     territory.json  { version:1, kind, spec, polygons, fingerprint }
//     meta.json       rev, history timeline, published/compiled records
//     journal.jsonl   one JSON line per state change
//     history/        content-addressed snapshots of map.json, gzip-compressed (<sha256 of the text>.json.gz; plain <sha256>.json of older work dirs are still read), last 200 distinct
//     out/            compile output (<id>.server.geojson, <id>.client.json), last-result.json
//       <id>.bake/    the baked tile pyramid of the parchment look (`bake` command): <id>.bake.json + lod<N>/t_<col>_<row>.webp
//     preview/        reserved for the preview track
//     backups/        <timestamp>/ copies of files publish overwrote
//     .lock           lock file (see kernel/fsStore.js)

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError } from '../kernel/errors.js';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..');
export const DEFAULT_WORK_ROOT = path.join(PACKAGE_ROOT, 'work');
export const DEFAULT_SHARED_DIR = path.join(REPO_ROOT, 'shared', 'maps');
export const ENV_ROOT = 'MAP_AGENT_ROOT';
export const ENV_SHARED = 'MAP_AGENT_SHARED';

/** Map ids that are live in the game (the one playable map, WorldConfig.DefaultMap on the server); publishing them needs an explicit --allow-live. */
export const LIVE_MAP_IDS = Object.freeze(['hearthfield']);

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESERVED = new Set(['con', 'prn', 'aux', 'nul', ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)]);

/**
 * @param {unknown} id
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkMapId(id) {
  if (typeof id !== 'string' || id === '') return { ok: false, reason: 'must be a non-empty string' };
  if (!ID_PATTERN.test(id)) return { ok: false, reason: 'use lower-case a-z, 0-9, _ and -, start with a letter or digit, at most 64 characters' };
  if (RESERVED.has(id)) return { ok: false, reason: `"${id}" is a reserved device name on Windows` };
  return { ok: true };
}

/** Throws AgentError DOC-002 when `id` is not a valid map id; returns it otherwise. */
export function assertMapId(id) {
  const res = checkMapId(id);
  if (!res.ok) throw new AgentError('DOC-002', `invalid map id ${JSON.stringify(id)}: ${res.reason}`, { where: { kind: 'param', name: 'map' } });
  return id;
}

/**
 * Resolves the work root and shared dir. Precedence: explicit option (CLI flag) > environment variable
 * (MAP_AGENT_ROOT / MAP_AGENT_SHARED) > default. Relative values are resolved against `cwd`.
 * @param {{ root?: string, shared?: string, env?: Record<string, string|undefined>, cwd?: string }} [opts]
 * @returns {{ root: string, shared: string }}
 */
export function resolveRoots({ root, shared, env = process.env, cwd = process.cwd() } = {}) {
  const pick = (explicit, envName, fallback) => {
    const value = explicit || env[envName] || fallback;
    return path.resolve(cwd, value);
  };
  return { root: pick(root, ENV_ROOT, DEFAULT_WORK_ROOT), shared: pick(shared, ENV_SHARED, DEFAULT_SHARED_DIR) };
}

/**
 * @typedef {object} WorkPaths
 * @property {string} dir `<root>/<id>`
 * @property {string} map map.json
 * @property {string} territory territory.json
 * @property {string} meta meta.json
 * @property {string} journal journal.jsonl
 * @property {string} history history/ directory
 * @property {string} out out/ directory
 * @property {string} preview preview/ directory
 * @property {string} backups backups/ directory
 * @property {string} lock .lock
 * @property {string} lastResult out/last-result.json
 * @property {string} server out/<id>.server.geojson
 * @property {string} client out/<id>.client.json
 * @property {string} bake out/<id>.bake/ (the tile pyramid folder)
 * @property {string} bakeManifest out/<id>.bake/<id>.bake.json
 */

/** @returns {WorkPaths} */
export function workPaths(root, id) {
  const dir = path.join(root, id);
  const out = path.join(dir, 'out');
  return {
    dir,
    map: path.join(dir, 'map.json'),
    territory: path.join(dir, 'territory.json'),
    meta: path.join(dir, 'meta.json'),
    journal: path.join(dir, 'journal.jsonl'),
    history: path.join(dir, 'history'),
    out,
    preview: path.join(dir, 'preview'),
    backups: path.join(dir, 'backups'),
    lock: path.join(dir, '.lock'),
    lastResult: path.join(out, 'last-result.json'),
    server: path.join(out, `${id}.server.geojson`),
    client: path.join(out, `${id}.client.json`),
    bake: path.join(out, `${id}.bake`),
    bakeManifest: path.join(out, `${id}.bake`, `${id}.bake.json`),
  };
}

/** WorkPaths for a work dir given directly (`<root>/<id>`): id = last path segment. @returns {WorkPaths} */
export function workPathsFromDir(dir) {
  const resolved = path.resolve(dir);
  return workPaths(path.dirname(resolved), path.basename(resolved));
}

/** Path of the history snapshot for a map hash: the gzip-compressed text (see doc/snapshots.js). */
export function snapshotPath(paths, hash) {
  return path.join(paths.history, `${hash}.json.gz`);
}

/** Path of a snapshot written before snapshots were compressed (still read; the next commit upgrades it). */
export function legacySnapshotPath(paths, hash) {
  return path.join(paths.history, `${hash}.json`);
}

/**
 * @typedef {object} SharedPaths
 * @property {string} dir `<shared>/<id>`
 * @property {string} map `<id>.json`
 * @property {string} server `<id>.server.geojson`
 * @property {string} client `<id>.client.json`
 * @property {string} territory `<id>.territory.json`
 * @property {string} render `<id>.render.png`
 * @property {string} bake `<id>.bake/` (the baked tile pyramid folder)
 * @property {string} bakeManifest `<id>.bake/<id>.bake.json`
 */

/** @returns {SharedPaths} */
export function sharedPaths(shared, id) {
  const dir = path.join(shared, id);
  return {
    dir,
    map: path.join(dir, `${id}.json`),
    server: path.join(dir, `${id}.server.geojson`),
    client: path.join(dir, `${id}.client.json`),
    territory: path.join(dir, `${id}.territory.json`),
    render: path.join(dir, `${id}.render.png`),
    bake: path.join(dir, `${id}.bake`),
    bakeManifest: path.join(dir, `${id}.bake`, `${id}.bake.json`),
  };
}
