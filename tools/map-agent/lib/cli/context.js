// The `ctx` every command receives.
//
//   ctx.map        map id, or null for map-less commands (list)
//   ctx.root       absolute work root (flag --root > env MAP_AGENT_ROOT > tools/map-agent/work)
//   ctx.shared     absolute shared maps dir (flag --shared > env MAP_AGENT_SHARED > <repo>/shared/maps)
//   ctx.dir        work dir of the map (<root>/<map>) or null
//   ctx.paths      WorkPaths of the map (map.json, territory.json, meta.json, out/, ...) or null
//   ctx.sharedPaths SharedPaths of the map (<shared>/<map>/<map>.json ...) or null
//   ctx.cwd, ctx.env
//   ctx.now()      Date (injectable clock)
//   ctx.log(msg)   one line to stderr (never stdout)
//   ctx.registry   the command registry
//   ctx.has(name)  whether a command exists (feature detection for validate / preview)
//   ctx.invoke(name, args)  runs another command through the same pipeline (validation, lock re-entrancy) and
//                  returns its full Envelope; the nested command shares this ctx's loaded doc/territory
//   ctx.doc        MapDocument, loaded on first access (throws DOC-001 when the map has no working copy)
//   ctx.territory  Territory, loaded on first access (throws TERR-005 when missing)
//   ctx.tryTerritory()  { territory, error }: the same without throwing (error = the TERR-004/005 AgentError)
//   ctx.adopt({ doc?, territory? })  register a freshly created/changed doc or territory (init, territory set)
//   ctx.currentRev()  revision of the map right now (loaded doc, else meta.json), null without a working copy

import { MapDocument } from '../doc/MapDocument.js';
import { Territory } from '../territory/Territory.js';
import { workPaths, sharedPaths } from '../doc/paths.js';
import { readTextIfExists } from '../kernel/fsStore.js';
import { AgentError } from '../kernel/errors.js';

export class CommandContext {
  /**
   * @param {{ registry: import('../commands/_registry.js').Registry, root: string, shared: string, map: string|null, cwd: string, env: Record<string, string|undefined>, now: () => Date, log: (msg: string) => void, state?: { doc: MapDocument|null, territory: Territory|null }, execute: (name: string, args: object, state: object) => Promise<import('./envelope.js').Envelope> }} init
   */
  constructor({ registry, root, shared, map, cwd, env, now, log, state, execute }) {
    this.registry = registry;
    this.root = root;
    this.shared = shared;
    this.map = map;
    this.cwd = cwd;
    this.env = env;
    this.now = now;
    this.log = log;
    this.paths = map ? workPaths(root, map) : null;
    this.dir = this.paths ? this.paths.dir : null;
    this.sharedPaths = map ? sharedPaths(shared, map) : null;
    this._state = state ?? { doc: null, territory: null };
    this._execute = execute;
  }

  has(name) {
    return this.registry.has(name);
  }

  invoke(name, args) {
    return this._execute(name, args, this._state);
  }

  get doc() {
    if (!this._state.doc) this._state.doc = MapDocument.load(this._requireDir(), { now: this.now });
    return this._state.doc;
  }

  get territory() {
    if (!this._state.territory) this._state.territory = Territory.load(this._requirePaths().territory);
    return this._state.territory;
  }

  /**
   * The territory, or the AgentError that says why there is none (TERR-005 missing, TERR-004 corrupt): the commands that
   * report a missing territory instead of failing ask this. Any other error still throws.
   * @returns {{ territory: Territory|null, error: AgentError|null }}
   */
  tryTerritory() {
    try {
      return { territory: this.territory, error: null };
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      return { territory: null, error: err };
    }
  }

  adopt({ doc, territory } = {}) {
    if (doc) this._state.doc = doc;
    if (territory) this._state.territory = territory;
  }

  currentRev() {
    if (this._state.doc) return this._state.doc.rev;
    if (!this.paths) return null;
    const text = readTextIfExists(this.paths.meta);
    if (text === null) return null;
    try {
      const rev = JSON.parse(text).rev;
      return Number.isInteger(rev) ? rev : null;
    } catch {
      return null;
    }
  }

  _requirePaths() {
    if (!this.paths) throw new Error('this command has no map; declare the MAP_PARAM to get ctx.paths/ctx.doc');
    return this.paths;
  }

  _requireDir() {
    return this._requirePaths().dir;
  }
}
