// OpContext: everything one op may use while it runs. Ops receive (ctx, params) and must be SYNCHRONOUS (they run
// inside withSeededIds, which shadows crypto.randomUUID for the duration of the call).
//
//   ctx.model            the working MapModel (a copy of the doc; the command commits it only when all ops succeeded)
//   ctx.emit             the emit choke point (create shapes through it)
//   ctx.policy / policyFor(kind)   territory policy of the batch (territoryPolicy.js): per shape kind ignore | warn | error | clip
//   ctx.territory        Territory | null
//   ctx.rng / rngFor(l)  seeded streams of THIS op (same batch seed + scope + op seed => same numbers)
//   ctx.shape(spec,rel)  ShapeSpec -> region          ctx.select(target,rel,opts) -> shapes
//   ctx.point(v,rel) / ctx.path(v,rel)                points / paths with @alias references resolved
//   ctx.fail(code,msg,{hint,where})  throws an AgentError naming ops[i] and the op; ctx.warn(...) records a diagnostic
//   ctx.shapeViews() / visibleModel()  the map as a FRESH build of the batch would see it at this op (see "Visibility" below)
//   ctx.part(label, fn)  run `fn` as a named PART of the op: its own stable id stream and, with an `as`, a child feature (see "Parts")
//   ctx.padding / ctx.minCorridor  the navmesh padding of the map (the actor radius) and the minimum corridor width (75)
//   ctx.previous  the previous incarnation of the feature this op replaces (deep copies of its shapes), to keep what must not move on a re-apply
//   ctx.resolveDecorType(type)  a decor `type` id checked against the public decor registry (OPS-187 / OPS-188); ctx.decorRegistry; ctx.decorSource is what to hand to contextFor() for a bake of "the world now"
//
// Visibility. When a batch is applied a second time, the map still holds the previous incarnation of every feature that a LATER op of
// the same batch re-creates (an op replaces only its own feature when it runs). An op that READS the world (a generator avoiding
// roads, a reference to another feature) would then see a different map on the second apply than on the first. So the engine tells
// every op which shapes belong to features that later ops of the batch re-create (`hidden`) and the readers below leave them out:
// an op sees only what is ABOVE it in the batch plus content the batch does not produce. Generators must read the world through
// ctx.shapeViews() / ctx.visibleModel() (or ctx.select / ctx.refShapes, which already do), never through ctx.model.
//
// Parts. A composite op that builds several things (walls, gates, buildings) wraps each in ctx.part('walls', () => ...):
//   - ids: every part draws its shape ids from its own seeded stream (`ids:<scope>/<label>`), so changing the number of gates never
//     re-labels the ids of the walls (the apply diff then shows real creations/deletions, not "changed");
//   - tree: with an `as`, the shapes made inside a part form an OWNED child feature `<as>~<label>` (genParent = <as>); parts nest (a part
//     inside a part is a grandchild). The op's own shapes (outside any part) are the feature's own members. See feature.js.
// A label is letters/digits/_/- (1-32 characters) and may be used once per parent per run. ctx.child is the same function.
//
// `rel` arguments are the param path relative to the op ("at", "shape.of", "path[2]"): they end up in messages and
// (for blob streams) in the rng label, so changing an unrelated param never moves a seeded shape.

import { AgentError } from '../kernel/errors.js';
import { diag, asciiSafe } from '../kernel/diagnostics.js';
import { createRng } from '../kernel/rng.js';
import { makeNoise } from '../geom/noise.js';
import { closestName } from '../kernel/suggest.js';
import { iterShapes, boundsOfShapes } from '../doc/shapes.js';
import { Emitter } from './emit.js';
import { parseRef, refProblem } from './refs.js';
import { evalTarget } from './selectors.js';
import { resolveShape, outlineRegions } from './shapeSpec.js';
import { readPoint, readPath } from './points.js';
import { meanReference } from './transform.js';
import { OPS_CODES, CODE_HINTS } from './codes.js';
import { resolvePolicy } from './territoryPolicy.js';
import { rankDiagnostic } from '../kernel/aggregate.js';
import { withSeededIds, collectIds } from '../doc/ids.js';
import { MIN_CORRIDOR } from '../kernel/limits.js';
import { subtreeMemberIds, noPrevious, PART_LABEL } from './feature.js';
import { DecorRegistryError, resolveDecorRegistry, suggestDecorTypes, listTypeIds } from '../decor/registry.js';

/** OPS-002 hints per position of the reference: only forms that position accepts (a bare shape id works for a target, not for a point). */
const REF_HINTS = Object.freeze({
  point: 'define it with "as" on an earlier op, or use an exact point/zone name such as "@Spawn", "@Elder Maren Home" or "@Camp A.centroid", a selector object such as {"kind":"point","name":"Spawn"}, or [x, y]',
  bounds: 'define it with "as" on an earlier op, or use an exact zone/point name such as "@Camp A.bounds"',
  shape: 'define it with "as" on an earlier op, or name an existing zone/point such as "@Camp A.outline", or use {"type":"ref","select":{"kind":"zone","name":"..."}}',
  target: 'define it with "as" on an earlier op, or use an exact zone/point name such as "@Camp A", a selector such as {"kind":"zone","name":"..."}, {"tag":"..."}, or a shape id',
});

export class OpContext {
  /**
   * @param {object} init
   * @param {import('../bridge/editorBridge.js').MapModel} init.model
   * @param {import('../territory/Territory.js').Territory|null} init.territory
   * @param {Error|null} [init.territoryError]
   * @param {string|object|undefined} init.policy the batch header value or an already resolved policy (territoryPolicy.js)
   * @param {import('./refs.js').AliasTable} init.refs
   * @param {number} init.index op index in the batch
   * @param {string} init.opName
   * @param {string|undefined} init.as
   * @param {string} init.seedKey batchSeed:scope:opSeed
   * @param {Map<string, number>} [init.batchAliases] every `as` of the batch -> op index (for "defined later" hints)
   * @param {{ zones: Set<string>, points: Set<string> }} init.baseNames contract names present when the batch started
   * @param {boolean} init.confirm op carries confirmRename / force
   * @param {number} [init.createBudget] how many more shapes the batch may create before OPS-019
   * @param {string|null} [init.prefix] message prefix instead of "ops[i] name: " (batch-level steps such as prune)
   * @param {Set<string>} [init.hidden] ids of the shapes this op must not see (features that a later op of the batch re-creates)
   * @param {Set<string>} [init.hiddenTags] the feature tags of those features (a container feature has no shapes to hide)
   * @param {string} [init.scope] the id scope of the op ("@as" or "#index:op"); default derived from as / index / opName
   * @param {Set<string>} [init.taken] ids in use (and reserved) when the op starts: shared with the seeded id factory of the op, see takenIds()
   * @param {import('../decor/registry.js').DecorRegistry|string|null} [init.decorRegistry] the decor registry, or the file to read it from; default: the registry file in its default place
   */
  constructor({ model, territory, territoryError = null, policy, refs, index, opName, as, seedKey, batchAliases = new Map(), baseNames, confirm, createBudget = Infinity, prefix = null, hidden = new Set(), hiddenTags = new Set(), scope, taken, decorRegistry = null }) {
    this.model = model;
    this._decorSource = decorRegistry;
    this._decor = null;
    this.territory = territory;
    this.territoryError = territoryError;
    this.policy = resolvePolicy(policy);
    this._prefix = prefix;
    this.refs = refs;
    this.index = index;
    this.opName = opName;
    this.as = as;
    this.seedKey = seedKey;
    this.batchAliases = batchAliases;
    this.baseNames = baseNames;
    this.confirm = confirm;
    this.createBudget = createBudget;
    /** @type {import('../kernel/diagnostics.js').Diagnostic[]} */
    this.diagnostics = [];
    /** Warnings that are judged at the END of the batch (warnLater): `d` is the diagnostic, `check(model)` says whether it still holds on the final model. @type {{ d: import('../kernel/diagnostics.js').Diagnostic, check: (model: any) => boolean }[]} */
    this.late = [];
    this._rng = null;
    this.hidden = hidden;
    this.hiddenTags = hiddenTags;
    /** What the feature this op replaces looked like before the batch removed it (feature.js PreviousIncarnation): `{ tags, shapes: [{ id, kind, tag, raw }] }`, empty for a new feature and for an op without `as`. */
    this.previous = noPrevious();
    this.scope = scope ?? (as !== undefined ? `@${as}` : `#${index}:${opName}`);
    this._taken = taken ?? null;
    this._takenSeen = 0;
    this._partPath = []; // the labels of the parts that become child features
    this._idPath = []; // the labels of every part, also the ones that only draw ids from their own stream
    this._partsUsed = new Set();
    this.emit = new Emitter(this);
  }

  /** The navmesh padding of the map = the actor radius (the server has no other): obstacles and the territory edge keep this much clear. */
  get padding() {
    return Number.isFinite(this.model.navMeshPadding) ? this.model.navMeshPadding : 10;
  }

  /** The look the map is drawn with (the map-level `look`, set by look.set): 'parchment', or '' when the map states none. */
  get look() {
    return typeof this.model.look === 'string' ? this.model.look : '';
  }

  /** The minimum corridor width between obstacles in authored units (the same number as `validate --min-corridor`): every default clearance of a generator derives from it. */
  get minCorridor() {
    return MIN_CORRIDOR;
  }

  // ---- diagnostics -------------------------------------------------------------------------------------------

  /** "ops[3] rect.add: " */
  get prefix() {
    return this._prefix ?? `ops[${this.index}] ${this.opName}: `;
  }

  /** The territory policy of one shape kind: 'ignore' | 'warn' | 'error' | 'clip'. */
  policyFor(kind) {
    return this.policy.for(kind);
  }

  _where(where) {
    if (where && where.kind && where.kind !== 'op') return where;
    return { kind: 'op', index: this.index, name: this.opName, ...(where ?? {}) };
  }

  /** Throws an AgentError (the batch is rolled back) that names this op. @returns {never} */
  fail(code, message, { hint, where } = {}) {
    throw new AgentError(code, `${this.prefix}${asciiSafe(message)}`, { where: this._where(where), hint: hint ?? CODE_HINTS[code] });
  }

  /** Records a warning / info diagnostic that names this op. `rank`: how bad it is among findings of its code (the aggregate shows the worst). */
  warn(code, message, { hint, where, level, rank } = {}) {
    const d = diag(code, `${this.prefix}${asciiSafe(message)}`, { level, where: this._where(where), hint: hint ?? CODE_HINTS[code] });
    this.diagnostics.push(rank === undefined ? d : rankDiagnostic(d, rank));
  }

  /**
   * Like warn(), but the diagnostic is only kept when `check(finalModel)` is true once the WHOLE batch has run: a finding about shapes that a later op of the
   * batch deletes or moves (a template that is deleted two ops later) must not be reported. The diagnostic keeps its place among the diagnostics of this op.
   * @param {string} code
   * @param {string} message
   * @param {{ hint?: string, where?: object, level?: 'error'|'warn'|'info', rank?: number }} opts as for warn()
   * @param {(finalModel: import('../bridge/editorBridge.js').MapModel) => boolean} check
   */
  warnLater(code, message, { hint, where, level, rank } = {}, check) {
    const d = diag(code, `${this.prefix}${asciiSafe(message)}`, { level, where: this._where(where), hint: hint ?? CODE_HINTS[code] });
    this.late.push({ d: rank === undefined ? d : rankDiagnostic(d, rank), check });
  }

  // ---- randomness --------------------------------------------------------------------------------------------

  get rng() {
    if (!this._rng) this._rng = createRng(`rng:${this.seedKey}`);
    return this._rng;
  }

  /** An independent stream for `label` (a fresh generator every call: same label => same sequence). */
  rngFor(label) {
    return createRng(`rng:${this.seedKey}:${label}`);
  }

  // The seed precedence of R2_PLUMBING section 8, once. A generated node (a blob, a ridge, a meander, a gradient contour ...) may carry a `seed` of its own: it
  // PINS the node absolutely, keyed by the kind and the seed alone, independent of the batch and op seeds. Without one the node belongs to the op: its stream comes
  // from the op key (batch seed : scope : op seed) and the node's `label`, so adding a node never changes the others.

  /** The key of a node's random stream: `<kind>:<seed>` when pinned, else `<kind>:<op key>:<label>`. */
  pinnedKey(kind, seed, label) {
    return seed !== undefined ? `${kind}:${seed}` : `${kind}:${this.seedKey}:${label}`;
  }

  /** A pinned node's generator: `createRng('<kind>:<seed>')`, else the op's own stream for `label` (rngFor). */
  pinnedRng(kind, seed, label) {
    return seed !== undefined ? createRng(`${kind}:${seed}`) : this.rngFor(label);
  }

  /** A pinned node's noise field (geom/noise.js) on pinnedKey. */
  pinnedNoise(kind, seed, label) {
    return makeNoise(this.pinnedKey(kind, seed, label));
  }

  /** The seed value a sub-stream is keyed by: the node's own seed, else this op's key. */
  pinnedSeed(seed) {
    return seed !== undefined ? seed : this.seedKey;
  }

  // ---- decor ---------------------------------------------------------------------------------------------------

  /** What a bake of this world is handed as the decor registry (a registry, a file, or null for the default place): `contextFor(ctx.visibleModel(), ctx.territory, { decorRegistry: ctx.decorSource })`. */
  get decorSource() {
    return this._decorSource;
  }

  /** The public decor registry (loaded on first use, then cached); OPS-188 when the file is missing or not a valid version 1 registry. */
  get decorRegistry() {
    if (this._decor === null) {
      try {
        this._decor = resolveDecorRegistry(this._decorSource);
      } catch (err) {
        if (!(err instanceof DecorRegistryError)) throw err;
        this.fail(OPS_CODES.E_DECOR_REGISTRY, `type: ${err.message}`);
      }
    }
    return this._decor;
  }

  /**
   * The decor types for the shape views (footprints), or undefined when the map has no decor or the registry cannot be read (the views then have no footprints and
   * nothing throws here: an unknown type or a missing registry is reported where it matters).
   */
  decorTypesIfKnown() {
    if (this.model.decor.length === 0) return undefined;
    try {
      return this.decorRegistry.decorTypes;
    } catch (err) {
      if (err instanceof AgentError) return undefined;
      throw err;
    }
  }

  /**
   * Checks a decor `type` against the registry and returns the registry entry (id, label, color, passable, shootThrough, footprint ...).
   * @param {unknown} type
   * @param {string} [rel] param name for messages
   * @returns {import('../decor/registry.js').DecorRegistry['types'][number]}
   */
  resolveDecorType(type, rel = 'type') {
    if (typeof type !== 'string' || type === '') {
      this.fail(OPS_CODES.E_PARAM, `${rel}: expected a decor type id such as "haystack", got ${JSON.stringify(type)}`, { hint: 'query <map> decor lists the types' });
    }
    const registry = this.decorRegistry;
    const found = registry.get(type);
    if (!found) {
      const near = suggestDecorTypes(registry, type);
      this.fail(OPS_CODES.E_DECOR_TYPE, `${rel}: ${JSON.stringify(type)} is not a decor type${near.length > 0 ? ` (did you mean ${near.map((n) => `"${n}"`).join(' or ')}?)` : ''}`, {
        hint: `types: ${listTypeIds(registry.ids())}; query <map> decor lists them by group with their description, colour and footprint`,
      });
    }
    return found;
  }

  // ---- territory ---------------------------------------------------------------------------------------------

  requireTerritory(rel = 'territory') {
    if (!this.territory) {
      this.fail(OPS_CODES.E_NO_TERRITORY, `${rel}: this needs the map territory but there is none${this.territoryError ? ` (${this.territoryError.message})` : ''}`, { hint: 'pin one with: territory <map> set <spec>' });
    }
    return this.territory;
  }

  // ---- references ----------------------------------------------------------------------------------------------

  /**
   * The ids "@name" stands for, in this order: an alias of this batch, the persisted feature tag, the exact name of a
   * zone or point of the CURRENT model (refs.js documents the order). null when nothing matches; OPS-021 when several
   * zones/points carry the name.
   */
  _refIds(ref, str, rel) {
    if (this.refs.has(ref.name)) {
      const stored = this.refs.ids(ref.name);
      // an alias of a creating op names the whole subtree of its feature (the children it made, the children adopted since)
      return this.refs.isFeature(ref.name) ? [...new Set([...stored, ...subtreeMemberIds(this.model, ref.name)])] : stored;
    }
    const group = this.model.groups.find((g) => g.genTag === ref.name && !this.hiddenTags.has(g.genTag));
    if (group) return subtreeMemberIds(this.model, ref.name);
    const named = [...this.model.zones.map((z) => ({ kind: 'zone', s: z })), ...this.model.points.map((p) => ({ kind: 'point', s: p }))].filter((e) => e.s.name === ref.name);
    if (named.length === 1) return [named[0].s.id];
    if (named.length > 1) {
      const zones = named.filter((e) => e.kind === 'zone').length;
      const points = named.length - zones;
      const what = [zones > 0 ? (zones === 1 ? 'a zone' : `${zones} zones`) : '', points > 0 ? (points === 1 ? 'a point' : `${points} points`) : ''].filter(Boolean).join(' and ');
      this.fail(OPS_CODES.E_AMBIGUOUS_REF, `${rel}: "${str}" is ambiguous: the name "${ref.name}" belongs to ${what}`, { where: { kind: named[0].kind, id: named[0].s.id, name: ref.name } });
    }
    return null;
  }

  /** Names a reference could have been meant as (aliases of this batch, feature tags, zone and point names) for "did you mean". */
  _knownNames() {
    return [...this.refs.names(), ...this.model.groups.map((g) => g.genTag).filter((t) => typeof t === 'string'), ...this.model.zones.map((z) => z.name), ...this.model.points.map((p) => p.name)];
  }

  /**
   * All shapes an @name / @name.prop names: alias of this batch, then persisted feature tag, then exact zone/point name.
   * `use` says where the reference sits (point | bounds | shape | target) so the hint of OPS-002 only offers forms that
   * position accepts.
   */
  refShapes(str, rel, use = 'target') {
    let ref = parseRef(str);
    const problem = refProblem(str);
    if (!ref || problem) this.fail(OPS_CODES.E_REF, `${rel}: ${problem ?? 'not a reference'}`);
    let ids = this._refIds(ref, str, rel);
    if (!ids && ref.role) {
      // a zone or point whose name really ends in a role word ("@Old.gate"): the whole text is the name
      const whole = { name: `${ref.name}.${ref.prop}`, prop: null };
      ids = this._refIds(whole, str, rel);
      if (ids) ref = whole;
    }
    if (!ids) {
      const later = this.batchAliases.get(ref.name);
      let hint;
      if (later !== undefined && later >= this.index) hint = `"${ref.name}" is defined later in this batch (ops[${later}]); move that op before this one`;
      else {
        const near = closestName(ref.name, this._knownNames());
        const guess = near ? `did you mean "@${near}"? ` : '';
        const dotted = ref.prop === null && ref.name.includes('.') ? 'if the part after the last dot is a property use .centroid, .bounds or .outline. ' : '';
        hint = `${guess}${dotted}${REF_HINTS[use] ?? REF_HINTS.target}`;
      }
      this.fail(OPS_CODES.E_REF, `${rel}: unknown reference "@${ref.name}"`, { hint });
    }
    const wanted = new Set(ids);
    const shapes = this.shapeViews().filter((s) => wanted.has(s.id));
    if (!ref.role) return shapes;
    const inRole = shapes.filter((s) => s.raw.role === ref.role);
    if (inRole.length === 0) {
      const present = [...new Set(shapes.map((s) => s.raw.role).filter((r) => typeof r === 'string'))].sort();
      this.fail(OPS_CODES.E_REF, `${rel}: "${str}" matches no shape with role "${ref.role}"`, {
        hint: present.length > 0 ? `the roles present in "@${ref.name}": ${present.join(', ')}` : `"@${ref.name}" has no shapes with a role (composite ops stamp roles such as wall, gate, entrance); use a selector with "has" for your own fields`,
      });
    }
    return inRole;
  }

  /**
   * Shape views of the map as a FRESH build of the batch would see it at this op: the previous incarnations of features that a later
   * op of the batch re-creates are left out (see the header). Painter order, the same objects as iterShapes.
   * @returns {import('../doc/shapes.js').Shape[]}
   */
  shapeViews() {
    const all = [...iterShapes(this.model, this.decorTypesIfKnown())];
    return this.hidden.size === 0 ? all : all.filter((s) => !this.hidden.has(s.id));
  }

  /**
   * The MapModel with the hidden shapes (and their groups) left out: a shallow clone, never to be modified; what generators read and what a
   * bake of "the world now" must see. Without hidden shapes it is the model itself.
   */
  visibleModel() {
    if (this.hidden.size === 0 && this.hiddenTags.size === 0) return this.model;
    const clone = Object.assign(Object.create(Object.getPrototypeOf(this.model)), this.model);
    for (const key of ['obstacleRects', 'obstaclePolygons', 'grids', 'zones', 'points', 'decor', 'colorZones', 'bakedObstacles']) clone[key] = this.model[key].filter((s) => !this.hidden.has(s.id));
    clone.groups = this.model.groups
      .filter((g) => !this.hiddenTags.has(g.genTag))
      .map((g) => (g.memberIds.some((id) => this.hidden.has(id)) ? { ...g, memberIds: g.memberIds.filter((id) => !this.hidden.has(id)) } : g));
    return clone;
  }

  // ---- ids and parts -----------------------------------------------------------------------------------------------

  /**
   * The Set of ids that are taken while this op runs: the ids of the map and the reserved group ids when the op started, plus every id the
   * op's streams produced since. The engine hands the same Set to the op's seeded id factory (withSeededIds `live`) and ctx.part does the
   * same for its nested factory, so no stream can produce an id another stream of the op already used.
   * @returns {Set<string>}
   */
  takenIds() {
    if (this._taken === null) this._taken = collectIds(this.model);
    for (; this._takenSeen < this.emit.created.length; this._takenSeen++) this._taken.add(this.emit.created[this._takenSeen].id);
    return this._taken;
  }

  /** The path of the part being built ("walls", "walls/gate") or null outside any part: recorded on every shape the emitter creates. */
  get partKey() {
    return this._partPath.length > 0 ? this._partPath.join('/') : null;
  }

  /**
   * Runs `fn` (synchronously) as the part `label` of this op: its shape ids come from their own seeded stream, and the shapes it creates form
   * the owned child feature `<as>~<label>` of the op's feature. Parts nest. Returns what `fn` returns.
   * `{ group: false }` keeps only the stable ids: the shapes stay members of the enclosing feature or part. Use it for many small pieces (every
   * instance of a scatter): a child feature per instance would be thousands of groups.
   * @template T
   * @param {string} label letters, digits, _ and -, 1 to 32 characters
   * @param {() => T} fn
   * @param {{ group?: boolean }} [opts]
   * @returns {T}
   */
  part(label, fn, { group = true } = {}) {
    if (typeof label !== 'string' || !PART_LABEL.test(label)) {
      this.fail(OPS_CODES.E_PART, `part label ${JSON.stringify(label)}: use letters, digits, _ and - (1 to 32 characters)`, { hint: 'a label names a part of the op, e.g. ctx.part("walls", () => ...); it ends up in the tag "<as>~walls"' });
    }
    if (typeof fn !== 'function') this.fail(OPS_CODES.E_PART, `part "${label}": the second argument must be a function`);
    const idPath = [...this._idPath, label];
    const key = idPath.join('/');
    if (this._partsUsed.has(key)) this.fail(OPS_CODES.E_PART, `part "${key}" was used twice in one run`, { hint: 'give every part of an op its own label (include the index when parts are made in a loop, e.g. "house-" + i)' });
    this._partsUsed.add(key);
    const outerIds = this._idPath;
    const outerParts = this._partPath;
    this._idPath = idPath;
    if (group) this._partPath = [...outerParts, label];
    try {
      return withSeededIds(`ids:${this.scope}/${key}`, fn, { live: this.takenIds() });
    } finally {
      this._idPath = outerIds;
      this._partPath = outerParts;
    }
  }

  /** The same function as part(): the tree-flavoured name (a composite op builds CHILD features of its own feature). */
  child(label, fn, opts) {
    return this.part(label, fn, opts);
  }

  /** @returns {{ x: number, y: number }} a reference as a point: @name or @name.centroid */
  refPoint(str, rel) {
    const ref = parseRef(str);
    if (ref && ref.prop !== null && ref.prop !== 'centroid' && !ref.role) this.fail(OPS_CODES.E_PARAM, `${rel}: "${str}" is not a point (use @${ref.name} or @${ref.name}.centroid)`);
    const shapes = this.refShapes(str, rel, 'point');
    if (shapes.length === 0) this.fail(OPS_CODES.E_REF, `${rel}: "${str}" names no shapes`, { hint: 'the op that defines it created nothing' });
    return meanReference(shapes);
  }

  /** @returns {{ minX: number, minY: number, maxX: number, maxY: number }} */
  refBounds(str, rel) {
    const ref = parseRef(str);
    if (ref && ref.prop !== null && ref.prop !== 'bounds' && !ref.role) this.fail(OPS_CODES.E_PARAM, `${rel}: "${str}" is not a bounding box (use @${ref.name}.bounds)`);
    const shapes = this.refShapes(str, rel, 'bounds');
    const b = boundsOfShapes(shapes);
    if (!b) this.fail(OPS_CODES.E_REF, `${rel}: "${str}" names no shapes`);
    return b;
  }

  // ---- resolvers (thin wrappers so ops need one import) ---------------------------------------------------------

  shape(spec, rel = 'shape') {
    return resolveShape(this, spec, rel);
  }

  select(target, rel = 'target', opts) {
    return evalTarget(this, target, rel, opts);
  }

  point(value, rel) {
    return readPoint(this, value, rel);
  }

  path(value, rel) {
    return readPath(this, value, rel);
  }

  /** Outline regions of shapes (for ops that want to work on what a target names). */
  outlines(shapes, rel) {
    return outlineRegions(this, shapes, rel);
  }
}
