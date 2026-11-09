// What every PUBLIC registry file of the toolkit (the ground palette, decor types) needs on the disk side, written once:
//
//   * where the file is looked for, first hit wins:  1. an env variable (an explicit file: tests, a scratch registry)
//                                                    2. <shared dir>/<file name>, when the file is there (the --shared / MAP_AGENT_SHARED dir of the command)
//                                                    3. <default dir>/<file name> (the repo's shared/maps)
//   * reading it with a small cache keyed by path + mtime + size (an unchanged file is parsed once; an edited one is read again),
//   * handing over "the registry" from a registry object, a file path or nothing (the default place),
//   * "did you mean" suggestions for a mistyped id, and the short id list a hint prints.
//
// The format itself (the parse and the error class) is the registry's own and comes in as `parse` / `ErrorClass`; see lib/ground/palette.js and
// lib/decor/registry.js, which are thin wiring over this module. Both are the only readers of their file in the toolkit.

import fs from 'node:fs';
import path from 'node:path';
import { closestName } from './suggest.js';

const CACHE_LIMIT = 4;

/**
 * @template R
 * @param {object} spec
 * @param {string} spec.fileName the registry file's name, e.g. 'decor_registry.json'
 * @param {string} spec.envName the env variable that names an explicit file
 * @param {string} spec.defaultDir where the repo's own copy lives (shared/maps)
 * @param {string} spec.label what the file is called in messages, e.g. 'decor registry'
 * @param {(json: unknown, opts: { source: string }) => R} spec.parse validates a parsed file; throws `ErrorClass` with reason 'invalid'
 * @param {new (message: string, info: { reason: 'missing'|'unreadable'|'invalid', file?: string }) => Error} spec.ErrorClass the registry's own error
 * @param {new (...args: any[]) => R} spec.RegistryClass the class `parse` returns (resolve passes an instance of it through)
 */
export function makeRegistryFile({ fileName, envName, defaultDir, label, parse, ErrorClass, RegistryClass }) {
  /** @type {Map<string, R>} key: file|mtimeMs|size */
  const cache = new Map();

  /**
   * Where the registry is read from.
   * @param {{ shared?: string, env?: Record<string, string|undefined>, cwd?: string }} [opts] `shared`: the shared maps dir of the command (--shared)
   * @returns {{ file: string, via: 'env'|'shared'|'repo' }}
   */
  function pathFor({ shared, env = process.env, cwd = process.cwd() } = {}) {
    const fromEnv = env[envName];
    if (fromEnv) return { file: path.resolve(cwd, fromEnv), via: 'env' };
    if (shared) {
      const inShared = path.join(shared, fileName);
      if (fs.existsSync(inShared)) return { file: inShared, via: 'shared' };
    }
    return { file: path.join(defaultDir, fileName), via: 'repo' };
  }

  /** The registry file of a command context (CommandContext: shared, env, cwd). */
  function forContext(ctx) {
    return pathFor({ shared: ctx.shared, env: ctx.env, cwd: ctx.cwd }).file;
  }

  /**
   * Reads and validates the registry file; the same unchanged file is parsed once.
   * @param {string} file absolute path
   * @returns {R}
   * @throws reason 'missing' | 'unreadable' | 'invalid' (an `ErrorClass`)
   */
  function load(file) {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw new ErrorClass(`the ${label} ${file} does not exist`, { reason: 'missing', file });
      throw new ErrorClass(`the ${label} ${file} cannot be read (${err.code ?? err.message})`, { reason: 'unreadable', file });
    }
    const key = `${file}|${stat.mtimeMs}|${stat.size}`;
    const hit = cache.get(key);
    if (hit) return hit;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      throw new ErrorClass(`the ${label} ${file} cannot be read (${err.code ?? err.message})`, { reason: 'unreadable', file });
    }
    let json;
    try {
      json = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch (err) {
      throw new ErrorClass(`the ${label} ${file} is not valid JSON (${err.message})`, { reason: 'invalid', file });
    }
    const registry = parse(json, { source: file });
    for (const k of cache.keys()) if (k.startsWith(`${file}|`)) cache.delete(k); // an older version of the same file
    cache.set(key, registry);
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return registry;
  }

  /** Drops every cached registry (tests). */
  function clearCache() {
    cache.clear();
  }

  /**
   * What a caller may hand over as "the registry": a registry object, a file path, or nothing (the default location).
   * @param {R|string|undefined|null} source
   * @param {{ shared?: string, env?: Record<string, string|undefined>, cwd?: string }} [where] used for the default location
   * @returns {R}
   */
  function resolve(source, where = {}) {
    if (source instanceof RegistryClass) return source;
    if (typeof source === 'string') return load(source);
    return load(pathFor(where).file);
  }

  return { pathFor, forContext, load, clearCache, resolve };
}

/**
 * Ids close to a mistyped one, best first: the members of a group the text names ("farm" -> the farm types), ids at a small edit distance (also ignoring
 * case and `-` vs `_`), ids that contain it or are contained in it, and ids whose label mentions it.
 * @param {unknown} typed
 * @param {{ id: string, items: { id: string, label: string }[] }[]} groups every group with its members, in file order
 * @param {{ limit?: number, also?: (text: string) => string[] }} [opts] `also`: more ids to offer for the normalised text (they come last, still within the limit)
 * @returns {string[]}
 */
export function suggestIds(typed, groups, { limit = 4, also } = {}) {
  if (typeof typed !== 'string' || typed === '') return [];
  const text = typed.trim().toLowerCase().replace(/[-\s]+/g, '_');
  const items = groups.flatMap((g) => g.items);
  const out = [];
  const add = (id) => {
    if (id !== typed && !out.includes(id)) out.push(id);
  };
  const group = groups.find((g) => g.id === text);
  if (group) for (const m of group.items) add(m.id);
  for (const m of items) if (m.id === text) add(m.id);
  const near = closestName(text, items.map((m) => m.id), { maxDistance: Math.max(2, Math.ceil(text.length / 4)) });
  if (near) add(near);
  if (text.length >= 3) {
    for (const m of items) if (m.id.includes(text) || text.includes(m.id) || m.label.toLowerCase().includes(text)) add(m.id);
    for (const g of groups) if (g.id.includes(text) || text.includes(g.id)) for (const m of g.items) add(m.id);
  }
  if (also) for (const id of also(text)) add(id);
  return out.slice(0, limit);
}

/** Lists ids for a message: "meadow, dry_grass, ... (12 in all)". */
export function listIds(ids, max = 14) {
  return ids.length > max ? `${ids.slice(0, max).join(', ')}, ... (${ids.length} in all)` : ids.join(', ');
}
