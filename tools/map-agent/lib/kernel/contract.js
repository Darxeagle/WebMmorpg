// The map <-> game-data NAMING CONTRACT, in one place. The server and the Google Sheet rows look zones and
// points up by EXACT name; ops (which create names), validation (which checks them) and publish (which
// locks them) all import these constants instead of repeating string literals.
//
//   - exactly one point named "Spawn" (kind "Spawn"): respawn target and the spawn point of a new character.
//   - "<NpcName> Home" (kind "Home"): where a stationary Civilian/Merchant NPC named <NpcName> stands.
//   - zones are looked up by exact name from POI rows.
//
// Pure data + string helpers, no I/O. Shared by the R1 tracks: do not duplicate these literals elsewhere.

export const SPAWN_NAME = 'Spawn';
export const SPAWN_KIND = 'Spawn';
export const HOME_SUFFIX = ' Home';
export const HOME_KIND = 'Home';

/**
 * Point kinds that may legitimately stand inside an obstacle / off the walkable area (decorative markers).
 * Every other point must be on reachable walkable ground (decision: "all points except a decorative list").
 */
export const DEFAULT_DECORATIVE_POINT_KINDS = Object.freeze(['Tower']);

/**
 * Point name for an NPC's home. The NPC name is used VERBATIM (case and inner spacing are part of the
 * contract); leading/trailing whitespace or an empty name is rejected rather than trimmed.
 * @param {string} npcName
 * @returns {string}
 */
export function homeName(npcName) {
  if (typeof npcName !== 'string' || npcName.length === 0) throw new TypeError('NPC name must be a non-empty string');
  if (npcName !== npcName.trim()) throw new TypeError(`NPC name must not have leading/trailing whitespace: "${npcName}"`);
  return npcName + HOME_SUFFIX;
}

/**
 * True when `name` has the "<Npc> Home" shape (non-empty NPC part, exactly the suffix at the end).
 * @param {unknown} name
 * @returns {boolean}
 */
export function isHomeName(name) {
  return typeof name === 'string' && name.length > HOME_SUFFIX.length && name.endsWith(HOME_SUFFIX) && name.slice(0, -HOME_SUFFIX.length).trim().length > 0;
}

/**
 * The NPC part of a "<Npc> Home" name, or null when it is not one.
 * @param {unknown} name
 * @returns {string|null}
 */
export function npcOfHomeName(name) {
  return isHomeName(name) ? /** @type {string} */ (name).slice(0, -HOME_SUFFIX.length) : null;
}

/**
 * Names that are part of the contract in a map model: every zone name and every point name (the previous
 * published `<id>.json` IS the name lock, see compile/publish.js).
 * @param {{zones?: {name?: string}[], points?: {name?: string}[]}} model
 * @returns {{zones: string[], points: string[]}}
 */
export function contractNames(model) {
  const named = (list) => (list ?? []).map((s) => s?.name).filter((n) => typeof n === 'string' && n.length > 0);
  return { zones: named(model.zones), points: named(model.points) };
}

/**
 * The name lock as a set of keys, `zone "X"` / `point "X"` (a name moving between kinds counts as removed).
 * Built from contractNames, so publish's lock and the ops guards' lock define a "contract name" once.
 * @param {{zones?: {name?: string}[], points?: {name?: string}[]}} model
 * @returns {Set<string>}
 */
export function nameLockKeys(model) {
  const { zones, points } = contractNames(model);
  return new Set([...zones.map((n) => `zone ${JSON.stringify(n)}`), ...points.map((n) => `point ${JSON.stringify(n)}`)]);
}

/**
 * The spawn the SERVER finds: the first point named exactly "Spawn" (the kind is irrelevant to the server). Heat
 * origin, preview windows and validation all start from this one.
 * @param {{points?: {name?: string}[]}} model
 * @returns {any|null}
 */
export function findSpawn(model) {
  return (model.points ?? []).find((p) => p?.name === SPAWN_NAME) ?? null;
}

/** A point that claims to be the spawn by name OR by kind (the ops guard and the preview style treat both as Spawn). */
export function isSpawnish(point) {
  return point?.name === SPAWN_NAME || point?.kind === SPAWN_KIND;
}

/** A point that marks an NPC's house: kind "Home" or an "<Npc> Home" name. */
export function isHomePoint(point) {
  return point?.kind === HOME_KIND || isHomeName(point?.name);
}

// ---- the naming RULES (facts only) ----------------------------------------------------------------------------

/**
 * One fact about a zone or point that breaks (or may break) the naming contract: no wording, no severity. The ops
 * guards (lib/ops/guards.js) keep the facts that involve a shape the op touched and refuse/warn; the validation checks
 * (lib/validation/checks/name.js) turn every fact into a finding. Fields by rule:
 *   empty             name missing or blank
 *   whitespace        name has leading/trailing/doubled spaces                     name
 *   duplicate         name shared with another shape of the same kind (EVERY member, incl. the first)   name, first, count
 *   home_pattern      point: kind "Home" without an "<Npc> Home" name (reason 'bad-name'), an "<Npc> Home" name with
 *                     another kind ('bad-kind'), or a Home whose NPC part has outer spaces ('untrimmed')   name, reason
 *   spawn_variant     point: caseVariant ("spawn", " Spawn "), kindMismatch (named Spawn, other kind), nameMismatch
 *                     (kind Spawn, other name)                                      name, caseVariant, kindMismatch, nameMismatch
 *   spawn_multiple    point named exactly "Spawn", more than one (EVERY member)       name, first, count
 *   zone_point_clash  point sharing its name with a zone                              name
 * @typedef {object} NamingProblem
 * @property {'empty'|'whitespace'|'duplicate'|'home_pattern'|'spawn_variant'|'spawn_multiple'|'zone_point_clash'} rule
 * @property {'zone'|'point'} kind
 * @property {number} index position in model.zones / model.points
 * @property {string} [name]
 * @property {number} [first] index of the first shape of a duplicate group
 * @property {number} [count] size of that group
 * @property {'bad-name'|'bad-kind'|'untrimmed'} [reason]
 * @property {boolean} [caseVariant] @property {boolean} [kindMismatch] @property {boolean} [nameMismatch]
 */

const isBlankName = (name) => typeof name !== 'string' || name.trim() === '';

/**
 * Every naming-contract fact of a map model, zones first then points, each in file order (duplicate groups sorted by
 * name). Pure and cheap (one pass per list).
 * @param {{ zones?: any[], points?: any[] }} model
 * @param {{ decorativeKinds?: Iterable<string> }} [opts] point kinds that may repeat (default DEFAULT_DECORATIVE_POINT_KINDS)
 * @returns {NamingProblem[]}
 */
export function namingProblems(model, { decorativeKinds = DEFAULT_DECORATIVE_POINT_KINDS } = {}) {
  const decorative = new Set(decorativeKinds);
  const zones = model.zones ?? [];
  const points = model.points ?? [];
  /** @type {NamingProblem[]} */
  const out = [];

  /** empty / whitespace per shape, then duplicate groups (members of `exempt` shapes never form a group) */
  const names = (kind, list, exempt) => {
    const groups = new Map();
    list.forEach((s, index) => {
      if (isBlankName(s?.name)) {
        out.push({ rule: 'empty', kind, index });
        return;
      }
      if (s.name !== s.name.trim() || /\s{2,}/.test(s.name)) out.push({ rule: 'whitespace', kind, index, name: s.name });
      if (exempt?.(s)) return;
      (groups.get(s.name) ?? groups.set(s.name, []).get(s.name)).push(index);
    });
    for (const [name, indices] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (indices.length > 1) for (const index of indices) out.push({ rule: 'duplicate', kind, index, name, first: indices[0], count: indices.length });
    }
  };
  names('zone', zones, null);
  names('point', points, (p) => decorative.has(p.kind));

  const spawns = [];
  points.forEach((p, index) => {
    const name = typeof p?.name === 'string' ? p.name : '';
    const kind = p?.kind;
    if (name === SPAWN_NAME) spawns.push(index);
    const caseVariant = name !== SPAWN_NAME && name.trim().toLowerCase() === SPAWN_NAME.toLowerCase();
    const kindMismatch = name === SPAWN_NAME && kind !== SPAWN_KIND;
    const nameMismatch = kind === SPAWN_KIND && name !== SPAWN_NAME;
    if (caseVariant || kindMismatch || nameMismatch) out.push({ rule: 'spawn_variant', kind: 'point', index, name, caseVariant, kindMismatch, nameMismatch });
    const homeLike = isHomeName(name);
    if (kind === HOME_KIND && !homeLike) out.push({ rule: 'home_pattern', kind: 'point', index, name, reason: 'bad-name' });
    else if (homeLike && kind !== HOME_KIND) out.push({ rule: 'home_pattern', kind: 'point', index, name, reason: 'bad-kind' });
    else if (kind === HOME_KIND) {
      const npc = /** @type {string} */ (npcOfHomeName(name));
      if (npc !== npc.trim()) out.push({ rule: 'home_pattern', kind: 'point', index, name, reason: 'untrimmed' });
    }
  });
  if (spawns.length > 1) for (const index of spawns) out.push({ rule: 'spawn_multiple', kind: 'point', index, name: SPAWN_NAME, first: spawns[0], count: spawns.length });

  const zoneNames = new Set(zones.map((z) => z?.name).filter((n) => typeof n === 'string' && n !== ''));
  points.forEach((p, index) => {
    if (typeof p?.name === 'string' && zoneNames.has(p.name)) out.push({ rule: 'zone_point_clash', kind: 'point', index, name: p.name });
  });
  return out;
}
