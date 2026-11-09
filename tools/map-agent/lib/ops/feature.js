// The feature kernel: replace-by-tag with slot preservation, group ids from their own namespace, provenance, and the feature TREE.
//
// Every creating op that carries `as: "<name>"` produces a FEATURE: a MapModel group named <name> whose `genTag`
// is <name> and whose members carry the matching `groupId` (all written through MapModel.addGroup /
// setGroupMembers). Re-running the op REPLACES the feature in place:
//
//   beginFeature  records where the old members sat (lowest array index per array, the group's index in `groups`)
//                 and removes them + the group (MapModel.removeById / removeGroup)
//   <op runs>     the new shapes are appended by MapModel.add*
//   endFeature    moves the new shapes back into the recorded slots (painter order of colorZones is SEMANTIC),
//                 creates the group again with its id and stamps genTag and the provenance
//
// Group ids: a new feature gets `featureGroupId(tag)` (doc/ids.js, its own namespace); a replaced feature keeps the id
// its group had, unless a shape holds that id now (an old map written before groups had their own namespace could have
// a group id equal to a member's id): then it is replaced by a fresh one, which repairs the map. The shape ids of the
// op are drawn with the group id reserved, so a shape never takes the id of its own group.
//
// The feature itself (not its owned children) also carries `genParams` (the params the op ran with, as authored: shapes, seeds, every option) and `genBatchSeed` (the master seed of
// the batch): with the op name and its `as` they are everything needed to make the feature again, so a tool can show the parameters and re-run the op with changes.
//
// Provenance (frozen interface with the query track): the group also carries `genBatch` (the label of the batch that made
// or last replaced it), `genOp` (the op name) and `genRev` (the revision that apply commits). A re-run that changes
// nothing keeps the old provenance (see settleProvenance), so replaying a batch stays a byte-identical no-op.
//
// THE TREE (R2): features nest. A group may carry `genParent`, the genTag of its parent feature (provenance only: no MapModel
// change; genTags never contain "/" or "~" except as below). Two kinds of child:
//   - OWNED children, made by the parent's own op through ctx.part(label, fn): their tag is `<parentTag>~<label>` (users cannot type
//     "~" in an `as`, so it never clashes) and they are created, replaced and pruned together with the parent;
//   - ADOPTED children: any other feature whose genParent names the parent (a creating op with `parent`, or feature.adopt). A replace
//     or prune of the parent leaves them alone and they stay attached (genParent is a plain tag string).
// A parent target ("@alias", {tag}) means its whole subtree (selectors: `descendants`, default true). A feature group with no members but
// children is a legal container (a settlement whose pieces are all parts); it is dropped only when it has no children left either.

import { KIND_TO_ARRAY } from '../bridge/editorBridge.js';
import { collectIds, featureGroupId } from '../doc/ids.js';
import { jsonClone } from './util.js';
import { stableStringify } from '../kernel/hash.js';

const ARRAY_NAMES = [...new Set(Object.values(KIND_TO_ARRAY))];
export const PROVENANCE_KEYS = Object.freeze(['genBatch', 'genOp', 'genRev', 'genParams', 'genBatchSeed']);
/** The provenance keys only the feature itself carries, not its owned children: what the op was given, so the feature can be made again (an editor can show and change it). */
const ROOT_ONLY_KEYS = new Set(['genParams', 'genBatchSeed']);
/** Separates a parent tag from the label of an owned child: `ashen~walls`. */
export const CHILD_SEP = '~';
/** A part label: it becomes the tail of a feature tag, so it follows the `as` alphabet (no dot, no slash, no tilde): letters, digits, _ and -, 1 to 32 characters. */
export const PART_LABEL = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

/**
 * THE way to make a part label from free text (a house, a camp, a crossing): lower-case ASCII letters and digits, any other run becomes one dash, apostrophes vanish
 * ("Elder Maren's House" -> elder-marens-house), accents are dropped ("Caf\u00e9" -> cafe), at most `max` characters, never starting or ending with a dash. `fallback` when nothing
 * usable is left. With `used` (a Set) the label is made unique (-2, -3 ...: the base is cut to leave room) and recorded there.
 * @param {unknown} text
 * @param {{ max?: number, fallback?: string, used?: Set<string>|null }} [opts]
 * @returns {string}
 */
export function partLabel(text, { max = 32, fallback = '', used = null } = {}) {
  let base = String(text)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/['\u2019]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  if (base === '') base = fallback;
  if (!used) return base;
  let label = base;
  for (let n = 2; used.has(label); n++) label = `${base.slice(0, max - 4)}-${n}`;
  used.add(label);
  return label;
}

/** The order in which the known keys of a feature group are written (so adopting/detaching never changes the byte layout of a group). */
const GROUP_KEY_ORDER = Object.freeze(['id', 'name', 'memberIds', 'genTag', 'genParent', ...PROVENANCE_KEYS]);

/** The group tagged `tag` (genTag), or null. @param {import('../bridge/editorBridge.js').MapModel} model @param {string} tag */
export function findFeatureGroup(model, tag) {
  return model.groups.find((g) => g.genTag === tag) ?? null;
}

/** The provenance fields a group carries (only the ones it has). */
export function provenanceOf(group) {
  const out = {};
  for (const key of PROVENANCE_KEYS) if (group && group[key] !== undefined) out[key] = group[key];
  return out;
}

// ---- the tree ---------------------------------------------------------------------------------------------------

/** The tag of the owned child `label` of `parentTag`. */
export const childTag = (parentTag, label) => `${parentTag}${CHILD_SEP}${label}`;

/** True for a group made by its parent's op (ctx.part): its tag starts with `<genParent>~`. */
export function isOwnedChild(group) {
  return typeof group?.genParent === 'string' && typeof group.genTag === 'string' && group.genTag.startsWith(`${group.genParent}${CHILD_SEP}`);
}

/** parent tag -> child groups, in groups order: THE child lookup of the feature tree (subtreeGroups, feature.adopt, query tags). @param {object[]} groups model.groups @returns {Map<string, object[]>} */
export function childIndex(groups) {
  const index = new Map();
  for (const g of groups) {
    if (typeof g.genTag !== 'string' || typeof g.genParent !== 'string') continue;
    if (!index.has(g.genParent)) index.set(g.genParent, []);
    index.get(g.genParent).push(g);
  }
  return index;
}

/**
 * The feature `tag` and its descendants, parents before children (depth first, children in model.groups order). Cycle-safe.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {string} tag
 * @param {{ descendants?: boolean, owned?: boolean }} [opts] descendants: false = the node alone; owned: follow only the children the parent's op made (ctx.part)
 * @returns {object[]} groups ([] when the tag does not exist)
 */
export function subtreeGroups(model, tag, { descendants = true, owned = false } = {}) {
  const root = findFeatureGroup(model, tag);
  if (!root) return [];
  if (!descendants) return [root];
  const index = childIndex(model.groups);
  const out = [];
  const seen = new Set();
  const visit = (g) => {
    if (seen.has(g)) return;
    seen.add(g);
    out.push(g);
    for (const child of index.get(g.genTag) ?? []) if (!owned || isOwnedChild(child)) visit(child);
  };
  visit(root);
  return out;
}

/** Member ids of the feature `tag` and (default) its subtree, deduplicated, node first. @returns {string[]} */
export function subtreeMemberIds(model, tag, opts) {
  const ids = [];
  const seen = new Set();
  for (const g of subtreeGroups(model, tag, opts)) {
    for (const id of g.memberIds) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

/**
 * The groups of the features `tags` and of the children their ops made (owned children, at any depth), found in one pass over the groups
 * (the engine asks this for every op of a batch, so it must not be quadratic). Tags without a group are ignored.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {Iterable<string>} tags
 * @returns {object[]}
 */
export function ownedClosure(model, tags) {
  const inside = new Set(tags);
  const taken = new Set();
  const out = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of model.groups) {
      if (taken.has(g) || typeof g.genTag !== 'string') continue;
      if (inside.has(g.genTag) || (isOwnedChild(g) && inside.has(g.genParent))) {
        taken.add(g);
        inside.add(g.genTag);
        out.push(g);
        grew = true;
      }
    }
  }
  return out;
}

/** The tags of the ancestors of `tag`, nearest first (stops at a missing parent and at a cycle). */
export function ancestorTags(model, tag) {
  const out = [];
  const seen = new Set([tag]);
  let g = findFeatureGroup(model, tag);
  while (g && typeof g.genParent === 'string' && !seen.has(g.genParent)) {
    out.push(g.genParent);
    seen.add(g.genParent);
    g = findFeatureGroup(model, g.genParent);
  }
  return out;
}

/** Feature groups whose genParent names a tag that no group has (the parent was deleted or replaced by something that no longer makes it). */
export function findDanglingParents(model) {
  const tags = new Set(model.groups.map((g) => g.genTag).filter((t) => typeof t === 'string'));
  return model.groups.filter((g) => typeof g.genTag === 'string' && typeof g.genParent === 'string' && !tags.has(g.genParent));
}

/**
 * Sets (or with null removes) the genParent of a group IN PLACE and rewrites its keys in the canonical order, so a group that was
 * adopted has the same bytes as one a creating op made under that parent.
 * @param {object} group
 * @param {string|null} parentTag
 */
export function setGenParent(group, parentTag) {
  if (parentTag === null) delete group.genParent;
  else group.genParent = parentTag;
  const entries = Object.entries(group);
  const rank = (key) => {
    const i = GROUP_KEY_ORDER.indexOf(key);
    return i < 0 ? GROUP_KEY_ORDER.length : i;
  };
  const ordered = entries.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e[0]) - rank(b.e[0]) || a.i - b.i).map((x) => x.e);
  for (const [key] of entries) delete group[key];
  for (const [key, value] of ordered) group[key] = value;
}

// ---- replace-by-tag -----------------------------------------------------------------------------------------------

/**
 * What a replaced feature looked like: the shapes of the previous incarnation (deep copies, `groupId` removed) with their kind and the tag of the
 * group (the feature or one of its owned children) they belonged to. An op reads it as `ctx.previous` to keep something the user should not see
 * move when the batch is applied again (camp.place keeps the camps where they are).
 * @typedef {{ tags: string[], shapes: { id: string, kind: string, tag: string, raw: any }[] }} PreviousIncarnation
 */

/**
 * Is the feature an op just made (the shapes `created`, now in `model`) the same as its previous incarnation: the same shapes with the same content (the group id and the
 * painter slots are not content)? This is what "the op re-made an identical feature" means; the per-op diff cannot say it (replacing a feature regroups its shapes in their
 * array, which shows as an order change of the shapes around them until the later ops put theirs back).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {PreviousIncarnation} previous
 * @param {{ id: string }[]} created
 */
export function sameFeatureContent(model, previous, created) {
  if (previous.shapes.length === 0 || previous.shapes.length !== created.length) return false;
  const before = new Map(previous.shapes.map((s) => [s.id, stableStringify(s.raw)]));
  for (const c of created) {
    const found = model.findById(c.id);
    if (!found) return false;
    const { groupId, ...raw } = found;
    if (before.get(c.id) !== stableStringify(raw)) return false;
  }
  return true;
}

/** @returns {PreviousIncarnation} the previous incarnation of a feature that did not exist */
export const noPrevious = () => ({ tags: [], shapes: [] });

/**
 * Removes the previous incarnation of feature `tag` (the feature and the children its op made; adopted children stay) and returns what
 * endFeature needs to put the new one back where the old one was.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {string} tag
 * @returns {{ tag: string, groupId: string, groupSlot: number, slots: Record<string, number>, removed: number, oldMembers: string[], oldProvenance: Record<string, unknown>|null, oldParent: string|undefined, oldGroups: { tag: string, groupId: string, provenance: Record<string, unknown>, members: string[] }[], previous: PreviousIncarnation }}
 *   `groupId`: the id the new group gets (reserved: pass it to the seeded id factory as taken); `oldMembers` / `slots` cover the whole removed
 *   subtree; `oldGroups` lists the removed groups (the feature first, then its owned descendants); `previous` is what the op may read as ctx.previous
 */
export function beginFeature(model, tag) {
  const root = findFeatureGroup(model, tag);
  if (!root) return { tag, groupId: featureGroupId(tag, collectIds(model)), groupSlot: -1, slots: {}, removed: 0, oldMembers: [], oldProvenance: null, oldParent: undefined, oldGroups: [], previous: noPrevious() };
  const nodes = subtreeGroups(model, tag, { owned: true });
  const oldMembers = [...new Set(nodes.flatMap((g) => g.memberIds))];
  const members = new Set(oldMembers);
  const slots = {};
  for (const arrayName of ARRAY_NAMES) {
    const index = model[arrayName].findIndex((s) => members.has(s.id));
    if (index >= 0) slots[arrayName] = index;
  }
  const groupSlot = Math.min(...nodes.map((g) => model.groups.indexOf(g)));
  const oldGroups = nodes.map((g) => ({ tag: g.genTag, groupId: g.id, provenance: provenanceOf(g), members: [...g.memberIds] }));
  const previous = { tags: nodes.map((g) => g.genTag), shapes: [] };
  for (const g of nodes) {
    for (const id of g.memberIds) {
      const found = model.findById(id);
      if (!found) continue;
      const { groupId, ...raw } = jsonClone(found); // the group id belongs to a group that is about to go
      previous.shapes.push({ id, kind: model.kindOf(id), tag: g.genTag, raw });
    }
  }
  const oldProvenance = provenanceOf(root);
  const oldParent = typeof root.genParent === 'string' ? root.genParent : undefined;
  let removed = 0;
  for (const id of oldMembers) {
    if (model.findById(id)) removed += 1;
    model.removeById(id);
  }
  for (const g of nodes) model.removeGroup(g.id);
  const taken = collectIds(model);
  const groupId = taken.has(root.id) ? featureGroupId(tag, taken) : root.id; // keep the id unless a shape holds it now
  return { tag, groupId, groupSlot, slots, removed, oldMembers, oldProvenance, oldParent, oldGroups, previous };
}

/**
 * Registers the shapes the op created as the feature `feature.tag` (group + genTag + groupId stamps + provenance) and
 * restores the array slots of the replaced incarnation. Shapes the op made inside ctx.part(label, ...) (their `part` is the label path,
 * "walls" or "walls/gate") become OWNED child features `<tag>~walls`, `<tag>~walls~gate` (genParent = their parent's tag); the shapes with
 * no part are the feature's own members. Must run inside the op's seeded-id scope (addGroup draws an id).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {ReturnType<typeof beginFeature>} feature
 * @param {{ id: string, array: string, part?: string|null }[]} created in creation order
 * @param {{ genBatch?: string, genOp?: string, genRev?: number|null }} [provenance] stamped on every group
 * @param {{ parent?: string|null }} [options] parent: the genParent of the feature (a `parent` param); omitted = the one the replaced feature had (adoption survives a replace)
 * @returns {object|null} the feature's group, or null when nothing was created
 */
export function endFeature(model, feature, created, provenance = {}, { parent } = {}) {
  if (created.length === 0) return null;
  const mine = new Set(created.map((c) => c.id));
  for (const [arrayName, slot] of Object.entries(feature.slots)) {
    const inFeature = model[arrayName].filter((s) => mine.has(s.id));
    if (inFeature.length === 0) continue;
    const others = model[arrayName].filter((s) => !mine.has(s.id));
    others.splice(Math.min(slot, others.length), 0, ...inFeature);
    model[arrayName] = others;
  }

  // the nodes of the subtree: the feature itself, then one node per part path (and per prefix of it), parents before children
  const nodes = [{ path: '', tag: feature.tag, parentTag: parent === undefined ? feature.oldParent : (parent ?? undefined), ids: [] }];
  const byPath = new Map([['', nodes[0]]]);
  const nodeFor = (path) => {
    if (byPath.has(path)) return byPath.get(path);
    const cut = path.lastIndexOf('/');
    const up = nodeFor(cut < 0 ? '' : path.slice(0, cut));
    const label = cut < 0 ? path : path.slice(cut + 1);
    const node = { path, tag: childTag(up.tag, label), parentTag: up.tag, ids: [] };
    byPath.set(path, node);
    nodes.push(node);
    return node;
  };
  for (const c of created) nodeFor(c.part ?? '').ids.push(c.id);

  const oldIds = new Map((feature.oldGroups ?? []).map((g) => [g.tag, g.groupId]));
  const taken = collectIds(model);
  const groups = [];
  for (const node of nodes) {
    const group = model.addGroup(node.tag, []);
    let id = node.path === '' ? feature.groupId : oldIds.get(node.tag);
    if (id === undefined || (node.path !== '' && taken.has(id))) id = featureGroupId(node.tag, taken);
    taken.add(id);
    group.id = id;
    group.genTag = node.tag;
    if (node.parentTag !== undefined) group.genParent = node.parentTag;
    for (const key of PROVENANCE_KEYS) if (provenance[key] !== undefined && provenance[key] !== null && (node.path === '' || !ROOT_ONLY_KEYS.has(key))) group[key] = provenance[key];
    model.setGroupMembers(group.id, node.ids);
    groups.push(group);
  }
  if (feature.groupSlot >= 0) {
    const set = new Set(groups);
    model.groups = model.groups.filter((g) => !set.has(g));
    model.groups.splice(Math.min(feature.groupSlot, model.groups.length), 0, ...groups);
  }
  return groups[0];
}

/**
 * After the whole batch: a feature whose content did not change keeps the provenance it had (so a no-op re-run writes
 * nothing, not even a new genRev); a feature that is new or changed keeps the fresh provenance endFeature stamped.
 * A touched entry with `subtree: true` (the feature an op replaced) is judged by its whole owned subtree: a container with no members of its own
 * is changed when any of its children changed.
 * @param {import('../bridge/editorBridge.js').MapModel} model the final model
 * @param {Map<string, { oldProvenance: Record<string, unknown>|null, oldMembers: string[], existed: boolean, subtree?: boolean }>} touched by tag
 * @param {{ created: {id:string}[], changed: {id:string}[], deleted: {id:string}[] }} net the net shape diff of the batch
 */
export function settleProvenance(model, touched, net) {
  const moved = new Set([...net.created, ...net.changed].map((e) => e.id));
  const gone = new Set(net.deleted.map((e) => e.id));
  for (const [tag, info] of touched) {
    if (!info.existed) continue; // a new feature: the stamp is the truth
    const group = findFeatureGroup(model, tag);
    if (!group) continue;
    const nowMembers = info.subtree ? subtreeMemberIds(model, tag, { owned: true }) : group.memberIds;
    const unchanged = !nowMembers.some((id) => moved.has(id)) && !info.oldMembers.some((id) => gone.has(id)) && nowMembers.length === info.oldMembers.length;
    if (!unchanged) continue;
    for (const key of PROVENANCE_KEYS) {
      if (ROOT_ONLY_KEYS.has(key)) {
        // the parameters follow the latest run, but an unchanged feature that had none (a map from before they were stored) stays byte-identical: nothing is stamped retroactively
        if (!(info.oldProvenance && info.oldProvenance[key] !== undefined)) delete group[key];
        continue;
      }
      if (info.oldProvenance && info.oldProvenance[key] !== undefined) group[key] = info.oldProvenance[key];
      else delete group[key];
    }
  }
}

/**
 * Drops feature groups (genTag) that lost all their members (their shapes were deleted) AND have no child feature left. Plain groups made
 * by the editor are never touched. A parent whose last child just went is dropped in the same pass.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {number} how many were dropped
 */
export function dropEmptyFeatureGroups(model) {
  const before = model.groups.length;
  for (;;) {
    const parents = new Set(model.groups.map((g) => g.genParent).filter((t) => typeof t === 'string'));
    const keep = model.groups.filter((g) => !(g.genTag !== undefined && g.memberIds.length === 0 && !parents.has(g.genTag)));
    if (keep.length === model.groups.length) break;
    model.groups = keep;
  }
  return before - model.groups.length;
}
