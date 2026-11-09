// The batch engine: runs the ops of a prepared batch, in order, against a WORKING MapModel and reports what
// changed. It performs no I/O and never touches the document: the `apply` command hands it a copy of the doc's
// model and commits the returned model only when every op succeeded (all or nothing).
//
// Per op:
//   1. creating op with `as`  ->  beginFeature: the previous incarnation (same tag) is removed, remembering slots; the
//      id of its group is reserved so no shape of the op can take it (feature.js)
//   2. op.run(ctx, params) inside withSeededIds(scope)  -> ids are deterministic, and random shapes use a stream
//      seeded by (batch seed, scope, op seed); scope is the op's `as` (stable when ops are inserted before it) or
//      its index. Ids do not depend on the seeds: re-rolling a seed moves the geometry, the objects keep their ids
//   3. endFeature: the new shapes get the feature group (genTag = as, provenance genBatch/genOp/genRev) and the old
//      array slots; the creating op's `order` param then places the new shapes in painter order
//   4. guards on the diff of this op: id integrity (no id on two objects), naming contract, name lock, territory
//      policy per shape kind, budgets
// After the last op: features of an earlier apply of this batch label that the batch no longer produces are reported
// (OPS-118) or pruned ("prune": true); the model is canonicalised (the exact fixed point `commit` would write); a feature
// whose content did not change keeps its old provenance; the NET diff of the whole batch is computed, so replacing a feature
// with an identical one yields an empty diff; the repeated warnings of the apply are aggregated into one per code.

import { AgentError } from '../kernel/errors.js';
import { diag, errorToDiagnostic, asciiSafe } from '../kernel/diagnostics.js';
import { withSeededIds } from '../doc/ids.js';
import { canonicalize } from '../doc/serialize.js';
import { iterShapes, boundsOfShapes } from '../doc/shapes.js';
import { getOp } from './library.js';
import { OpContext } from './context.js';
import { AliasTable } from './refs.js';
import { beginFeature, endFeature, dropEmptyFeatureGroups, settleProvenance, ownedClosure, subtreeMemberIds, findDanglingParents, ancestorTags, sameFeatureContent } from './feature.js';
import { resolveFeatureGroup } from './parent.js';
import { runOpGuards } from './opGuards.js';
import { idBaseline, idViolations, describeViolations } from './integrity.js';
import { aggregateByCode } from '../kernel/aggregate.js';
import { resolvePolicy } from './territoryPolicy.js';
import { applyOrder } from './order.js';
import { findOrphans, listFeatures, featureWhere, pruneOrphans } from './prune.js';
import { snapshotModel, diffSnapshots } from '../doc/diff.js';
import { nameSets, countSpawn, checkContract, checkTerritory, checkBudgets } from './guards.js';
import { meanReference } from './transform.js';
import { OPS_CODES, CODE_HINTS } from './codes.js';
import { OBSTACLE_LIMIT, DECOR_WARN } from '../kernel/limits.js';
import { MAX_BATCH_CREATED, describeCounts, countKinds, round2, jsonClone } from './util.js';

const LIST_CAP = 100;
const ALIAS_IDS_CAP = 20;
/** `outcome.details` of one op is returned as ops[i].details; beyond this many characters of JSON it is replaced by a marker (the apply result must stay readable). */
const DETAILS_CAP = 16000;

/**
 * @typedef {object} OpRecord
 * @property {number} index
 * @property {string} op
 * @property {string|null} as
 * @property {string} summary what the op did (created / changed / deleted counts)
 * @property {Record<string, number>} created counts by shape kind
 * @property {Record<string, number>} changed
 * @property {Record<string, number>} deleted
 * @property {boolean} replaced true when a previous incarnation of the feature was replaced
 * @property {string} [warning] the code of the first warning or error this op raised (info is not counted); absent when it raised none
 *
 * @typedef {object} BatchOutcome
 * @property {boolean} ok
 * @property {import('../bridge/editorBridge.js').MapModel} [model] the canonical resulting model (ok only)
 * @property {Record<string, unknown>} [extras]
 * @property {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics warnings/info of the ops, or the error that stopped the batch
 * @property {ReturnType<typeof summarizeDiff>} [diff] net diff of the whole batch
 * @property {OpRecord[]} [ops]
 * @property {Record<string, object>} [aliases]
 * @property {{ index: number, text: string }[]} [notes]
 * @property {object} [stats]
 */

function summarizeDiff(diff) {
  const cap = (list) => ({ list: list.slice(0, LIST_CAP), total: list.length });
  const created = cap(diff.created.map(({ kind, id, name }) => ({ kind, id, name })));
  const changed = cap(diff.changed.map(({ kind, id, name, fields }) => ({ kind, id, name, fields })));
  const deleted = cap(diff.deleted.map(({ kind, id, name }) => ({ kind, id, name })));
  return {
    created: created.list,
    changed: changed.list,
    deleted: deleted.list,
    counts: {
      created: diff.created.length,
      changed: diff.changed.length,
      deleted: diff.deleted.length,
      byKind: { created: countKinds(diff.created), changed: countKinds(diff.changed), deleted: countKinds(diff.deleted) },
      groups: diff.groups,
      ...(diff.map ? { map: diff.map.length } : {}),
    },
    truncated: [created, changed, deleted].some((c) => c.total > LIST_CAP),
    ...(diff.map ? { map: diff.map } : {}),
  };
}

/**
 * The one-line summary of an op. Non-creating ops say what they say; a creating op says what it created / changed / deleted and appends the
 * `summary` its run() returned (a composite: "wall: 3 piece(s), 3 gap(s)").
 */
function opSummary(def, op, diff, outcome) {
  if (outcome.summary && def.kind !== 'create') return outcome.summary;
  const parts = [];
  const c = describeCounts(countKinds(diff.created));
  const m = describeCounts(countKinds(diff.changed));
  const d = describeCounts(countKinds(diff.deleted));
  if (c) parts.push(`created ${c}`);
  if (m) parts.push(`changed ${m}`);
  if (d) parts.push(`deleted ${d}`);
  if (outcome.summary) parts.push(outcome.summary);
  return parts.length > 0 ? parts.join('; ') : 'no change';
}

/** `outcome.details` as JSON data for ops[i].details (a copy, so later ops cannot change it; a huge one is replaced by a marker). */
function opDetails(outcome) {
  if (outcome.details === undefined) return undefined;
  const copy = jsonClone(outcome.details);
  const chars = JSON.stringify(copy ?? null).length;
  return chars > DETAILS_CAP ? { truncated: true, chars } : copy;
}

/** Per-op notices derived from the emitter's tallies (kept out of the ops so they stay small). */
function noticeDiagnostics(ctx, def, op, tagged) {
  const e = ctx.emit;
  if (e.holesSplit > 0) ctx.warn(OPS_CODES.I_HOLES_SPLIT, `the shape had holes and was split into ${e.holesSplit} hole-free piece(s) (obstacle polygons and colour zones are single rings)`, { level: 'info' });
  if (e.repaired > 0) ctx.warn(OPS_CODES.I_REPAIRED, `${e.repaired} outline(s) were repaired after rounding to whole numbers (split or reduced)`, { level: 'info' });
  if (e.clippedAway > 0) ctx.warn(OPS_CODES.I_CLIPPED, `${e.clippedAway} shape(s) lay completely outside the territory and were dropped (territory policy "clip")`, { level: 'info' });
  // never silent: an outline whose repair after rounding still lost area (a thin tail, a sliver) is said so; an op that created nothing says OPS-108 already
  if (e.lostRings > 0 && e.created.length > 0) ctx.warn(OPS_CODES.W_GEOMETRY_LOST, `${e.lostRings} outline(s) lost about ${Math.round(e.lostArea)} square units (or vanished) when rounded to whole numbers: they are too thin or too spiky`, { rank: e.lostArea });
  if (def.kind === 'create') {
    if (op.as === undefined && e.created.length > 0) ctx.warn(OPS_CODES.W_NO_AS, 'no "as": these objects cannot be replaced by a re-run (re-applying this batch adds them again)', { hint: 'give the op an "as" name, e.g. "as": "camp-a"' });
    if (e.created.length === 0) ctx.warn(OPS_CODES.W_CREATED_NOTHING, tagged ? 'the op created nothing; the previous objects of this "as" were removed' : 'the op created nothing', { hint: 'check the shape: it may be empty or clipped away by the territory' });
  }
}

/** The shapes an alias stands for in `model`: what its op named, and for the tag of a feature the whole subtree (children it made, children adopted since). */
function aliasIds(model, refs, name) {
  const stored = refs.ids(name);
  return refs.isFeature(name) ? [...new Set([...stored, ...subtreeMemberIds(model, name)])] : stored;
}

function aliasSummaries(model, refs) {
  const views = [...iterShapes(model)];
  const out = {};
  for (const name of refs.names()) {
    const wanted = new Set(aliasIds(model, refs, name));
    const shapes = views.filter((s) => wanted.has(s.id));
    const bounds = boundsOfShapes(shapes);
    const mean = shapes.length > 0 ? meanReference(shapes) : null;
    out[name] = {
      count: shapes.length,
      kinds: countKinds(shapes),
      ids: shapes.slice(0, ALIAS_IDS_CAP).map((s) => s.id),
      ...(bounds ? { bounds } : {}),
      ...(mean ? { centroid: { x: round2(mean.x), y: round2(mean.y) } } : {}),
    };
  }
  return out;
}

/** The id invariant after an op: the batch must not have given one id to two objects (integrity.js). */
function checkIds(ctx, model, baseIds) {
  const violations = idViolations(model, baseIds);
  if (violations.length > 0) ctx.fail(OPS_CODES.E_ID_INTEGRITY, `id integrity: ${describeViolations(violations)}`, { where: { kind: 'op', index: ctx.index, name: ctx.opName, id: violations[0].id } });
}

/**
 * Runs a prepared batch on `model` (a working copy; it is modified in place).
 * @param {object} args
 * @param {import('../bridge/editorBridge.js').MapModel} args.model
 * @param {Record<string, unknown>} [args.extras] top-level keys MapModel cannot carry (kept verbatim)
 * @param {import('../territory/Territory.js').Territory|null} [args.territory]
 * @param {Error|null} [args.territoryError] why there is no territory (for messages)
 * @param {import('./batch.js').PreparedBatch} args.batch
 * @param {number|null} [args.rev] the revision this apply will commit (base + 1): stamped as `genRev` on the features it makes or replaces
 * @param {string} [args.fallbackLabel] the history label, used as `genBatch` when the batch has no label of its own
 * @param {(msg: string) => void} [args.log] stderr logger (stacks of internal errors)
 * @param {import('../decor/registry.js').DecorRegistry|string|null} [args.decorRegistry] the decor registry (or the file to read it from) the `type` of decor is checked against and the walkable area of the map is baked with; default: the registry file in its default place (read only when the map has decor or an op uses a decor type)
 * @returns {BatchOutcome}
 */
export function runBatch({ model, extras = {}, territory = null, territoryError = null, batch, rev = null, fallbackLabel = '', log = () => {}, decorRegistry = null }) {
  const diagnostics = [];
  const policy = resolvePolicy(batch.territory);
  if (policy.uses('clip') && !territory) {
    return { ok: false, diagnostics: [diag(OPS_CODES.E_NO_TERRITORY, `territory policy "clip" needs the map territory but there is none${territoryError ? ` (${asciiSafe(territoryError.message)})` : ''}`, { where: { kind: 'territory' }, hint: 'pin one with: territory <map> set <spec>' })] };
  }
  if (!territory) diagnostics.push(diag(OPS_CODES.I_NO_TERRITORY, 'the map has no usable territory: territory checks were skipped', { where: { kind: 'territory' }, hint: 'pin one with: territory <map> set <spec>' }));

  const refs = new AliasTable();
  const baseNames = nameSets(model);
  const baseIds = idBaseline(model);
  const batchAliases = new Map(batch.ops.filter((o) => o.as !== undefined).map((o) => [o.as, o.index]));
  const createOps = batch.ops.filter((o) => o.as !== undefined && getOp(o.op).kind === 'create');
  const produced = new Set(createOps.map((o) => o.as));
  const touched = new Map(); // feature tag -> what settleProvenance needs
  const genBatch = batch.label !== '' ? batch.label : fallbackLabel;
  const danglingBefore = new Set(findDanglingParents(model).map((g) => g.id)); // parents that were already missing before this batch are not its doing
  const snap0 = snapshotModel(model);
  let snap = snap0;
  /** @type {OpRecord[]} */
  const records = [];
  const lateByOp = []; // warnings judged on the final model (ctx.warnLater): { index, pos (where among the diagnostics), items }
  const notes = [];
  let createdTotal = 0;
  let verticesTotal = 0;
  let current = null;

  try {
    // PRUNE FIRST. With "prune": true the features this batch no longer produces are deleted BEFORE the ops run, so no op can see them (visibility,
    // selectors, references, avoid lists): one apply reaches the fixed point and the next one of the same batch changes nothing (it used to place the
    // scatter around a crag that the same apply then pruned). Without "prune" the orphans stay in the map, ops see them and they are only reported (below).
    let orphans = [];
    let pruned = false;
    if (batch.prune) {
      orphans = findOrphans(model, batch, produced);
      if (orphans.length > 0) {
        const where = featureWhere(model, orphans[0]); // positions are read while the shapes still exist
        const examples = orphans.slice(1, 4).map((o) => featureWhere(model, o));
        pruneOrphans({ model, orphans, context: { territory, territoryError, policy, refs, batchAliases, baseNames, index: batch.ops.length } });
        pruned = true;
        const shapesTotal = orphans.reduce((n, o) => n + o.shapes, 0);
        diagnostics.push(diag(OPS_CODES.I_PRUNED, `pruned ${orphans.length} feature(s) (${shapesTotal} shape(s)) that earlier applies of the batch "${asciiSafe(batch.label)}" made and this one no longer produces (before the ops ran): ${listFeatures(orphans)}`, { where, count: orphans.length, examples, hint: 'undo restores them; the diff lists the deleted shapes' }));
        snap = snapshotModel(model); // the per-op diffs (guards, summaries) start from the pruned map: the deletions belong to the batch, not to its first op
      }
    }

    for (const op of batch.ops) {
      const def = getOp(op.op);
      const scope = op.as !== undefined ? `@${op.as}` : `#${op.index}:${op.op}`;
      // VISIBILITY: the features that a LATER op of this batch re-creates still hold their previous incarnation (an op replaces only its own
      // feature). A fresh build of the batch would not have them yet, so this op must not see them (the batch is then the same function of
      // its ops on a first apply and on every re-apply). Owned children go with their feature; adopted children stay (the later op keeps them).
      const hidden = new Set();
      const hiddenTags = new Set();
      for (const g of ownedClosure(model, createOps.filter((o) => o.index > op.index).map((o) => o.as))) {
        hiddenTags.add(g.genTag);
        for (const id of g.memberIds) hidden.add(id);
      }
      const ctx = new OpContext({
        model,
        territory,
        territoryError,
        policy,
        refs,
        index: op.index,
        opName: op.op,
        as: op.as,
        scope,
        seedKey: `${batch.seed}:${scope}:${op.seed ?? 0}`,
        batchAliases,
        baseNames,
        confirm: op.params.confirmRename === true || op.params.force === true,
        createBudget: MAX_BATCH_CREATED - createdTotal,
        hidden,
        hiddenTags,
        decorRegistry,
      });
      current = ctx;

      const before = { names: nameSets(model), spawn: countSpawn(model) };
      const tagged = def.kind === 'create' && op.as !== undefined;
      // the parent of the feature this op makes (`parent` param): resolved before the old incarnation is removed, and never itself or one of its own descendants
      let parentTag;
      const parentParam = op.params.parent ?? (tagged ? def.autoParent?.(ctx, op.params) : undefined);       // an op may hang its feature under one by itself (house.road: under the building)
      if (tagged && parentParam !== undefined) {
        parentTag = resolveFeatureGroup(ctx, parentParam, 'parent').genTag;
        if (parentTag === op.as || ancestorTags(model, parentTag).includes(op.as)) {
          ctx.fail(OPS_CODES.E_PARENT, `parent: "${parentTag}" is "${op.as}" itself or lies below it (a feature cannot be its own ancestor)`, { hint: 'hang the feature under a feature that is not part of it' });
        }
      }
      const feature = tagged ? beginFeature(model, op.as) : null;
      if (feature) {
        ctx.previous = feature.previous;
        touched.set(op.as, { oldProvenance: feature.oldProvenance, oldMembers: feature.oldMembers, existed: feature.groupSlot >= 0, subtree: true });
        // the children the op made last time: unchanged ones keep their provenance too
        for (const old of feature.oldGroups.slice(1)) touched.set(old.tag, { oldProvenance: old.provenance, oldMembers: old.members, existed: true });
      }
      const taken = ctx.takenIds(); // the ids of the map now: shared with the op's id stream and its parts (ctx.part), see OpContext.takenIds
      if (feature) taken.add(feature.groupId); // the group id is reserved: no shape of this op may draw it (that was bug B1)
      let outcome = {};
      withSeededIds(
        `ids:${scope}`, // NOT the batch/op seed: re-rolling a seed changes the geometry of a feature, never its ids (replace in place)
        () => {
          outcome = def.run(ctx, op.params) ?? {};
          if (typeof outcome.then === 'function') throw new TypeError(`op ${op.op} returned a promise: ops must be synchronous (they run inside the seeded-id scope)`);
          if (tagged) endFeature(model, feature, ctx.emit.created, { genBatch: genBatch !== '' ? genBatch : undefined, genOp: op.op, genRev: rev, genParams: jsonClone({ ...op.params, ...(op.seed !== undefined ? { seed: op.seed } : {}) }), genBatchSeed: batch.seed }, { parent: parentTag });
        },
        { live: taken },
      );
      if (def.kind === 'create' && op.params.order !== undefined && ctx.emit.created.length > 0) {
        // `orderKinds` of the op: a composite whose pieces live in several arrays orders only the kind `order: {above: ...}` can address
        const kinds = def.orderKinds ? new Set(def.orderKinds) : null;
        const mine = new Set(ctx.emit.created.filter((c) => !kinds || kinds.has(c.kind)).map((c) => c.id));
        if (mine.size > 0) applyOrder(ctx, [...iterShapes(model)].filter((s) => mine.has(s.id)), op.params.order, 'order');
      }
      dropEmptyFeatureGroups(model);

      const snapAfter = snapshotModel(model);
      const diff = diffSnapshots(snap, snapAfter);
      checkIds(ctx, model, baseIds);
      checkContract(ctx, diff, before);
      checkTerritory(ctx, diff);
      checkBudgets(ctx);
      runOpGuards(ctx, { diff, def, op }); // the guards the areas registered (opGuards.js)
      noticeDiagnostics(ctx, def, op, tagged);
      verticesTotal += ctx.emit.vertices;

      createdTotal += ctx.emit.created.length;

      if (op.as !== undefined) {
        const targets = outcome.targets ?? (def.kind === 'create' ? ctx.emit.created.map((c) => c.id) : diff.changed.map((e) => e.id));
        refs.define(op.as, targets, { feature: tagged });
      }
      if (outcome.note) notes.push({ index: op.index, text: outcome.note });
      const details = opDetails(outcome);
      const warning = ctx.diagnostics.find((d) => d.level !== 'info')?.code;
      records.push({
        index: op.index,
        op: op.op,
        as: op.as ?? null,
        summary: opSummary(def, op, diff, outcome),
        created: countKinds(diff.created),
        changed: countKinds(diff.changed),
        deleted: countKinds(diff.deleted),
        replaced: Boolean(feature && feature.removed > 0),
        ...(warning !== undefined ? { warning } : {}),
        ...(details !== undefined ? { details } : {}),
      });
      // an op that replaced its feature with an identical one (a re-apply) does not repeat its INFO notices (what the barrier does, a gradient has fewer bands, a scatter
      // is density limited ...): they were said when the feature was made; warnings and errors are always said
      const unchanged = tagged && feature.removed > 0 && sameFeatureContent(model, feature.previous, ctx.emit.created);
      diagnostics.push(...(unchanged ? ctx.diagnostics.filter((d) => d.level !== 'info') : ctx.diagnostics));
      if (ctx.late.length > 0) lateByOp.push({ index: op.index, pos: diagnostics.length, items: ctx.late });
      snap = snapAfter;
      current = null;
    }

    // features an earlier apply of this batch label made and this batch no longer produces: with "prune" they are gone already (above); otherwise warn
    if (!batch.prune) {
      orphans = findOrphans(model, batch, produced);
      if (orphans.length > 0) {
        const where = featureWhere(model, orphans[0]);
        const examples = orphans.slice(1, 4).map((o) => featureWhere(model, o));
        const shapesTotal = orphans.reduce((n, o) => n + o.shapes, 0);
        const label = asciiSafe(batch.label);
        diagnostics.push(diag(OPS_CODES.W_ORPHANS, `${orphans.length} feature(s) (${shapesTotal} shape(s)) made by earlier applies of the batch "${label}" are no longer produced by it and were left in place: ${listFeatures(orphans)}`, { where, count: orphans.length, examples, hint: CODE_HINTS[OPS_CODES.W_ORPHANS] }));
      }
    }

    // child features that were attached to a parent this batch removed (deleted, pruned, or replaced by nothing): they stay as top-level features
    const lost = findDanglingParents(model).filter((g) => !danglingBefore.has(g.id));
    if (lost.length > 0) {
      const names = lost.slice(0, 5).map((g) => `"${asciiSafe(g.genTag)}" (parent "${asciiSafe(g.genParent)}")`).join(', ');
      diagnostics.push(diag(OPS_CODES.W_PARENT_LOST, `${lost.length} child feature(s) lost their parent and are top-level features now: ${names}${lost.length > 5 ? ', ...' : ''}`, { where: { kind: 'batch', name: lost[0].genTag }, count: lost.length }));
    }

    const canon = canonicalize(model, extras);
    const finalModel = canon.changed ? canon.model : model;
    const finalExtras = canon.changed ? canon.extras : extras;
    // warnings about things that may not survive the batch (a template deleted two ops later) are judged now, on the final model, and put back where they were raised
    for (const { index, pos, items } of [...lateByOp].reverse()) {
      const kept = items.filter((i) => i.check(finalModel));
      if (kept.length === 0) continue;
      diagnostics.splice(pos, 0, ...kept.map((i) => i.d));
      const record = records[index];
      if (record && record.warning === undefined) {
        const first = kept.find((i) => i.d.level !== 'info');
        if (first) record.warning = first.d.code;
      }
    }
    const finalViolations = idViolations(finalModel, baseIds);
    if (finalViolations.length > 0) throw new AgentError(OPS_CODES.E_ID_INTEGRITY, `id integrity: ${describeViolations(finalViolations)}`, { where: { kind: 'batch' }, hint: CODE_HINTS[OPS_CODES.E_ID_INTEGRITY] });
    settleProvenance(finalModel, touched, diffSnapshots(snap0, snapshotModel(finalModel)));
    const net = diffSnapshots(snap0, snapshotModel(finalModel));
    if (net.created.length + net.changed.length + net.deleted.length + (net.map?.length ?? 0) === 0) diagnostics.push(diag(OPS_CODES.I_NO_CHANGE, 'the batch changed nothing (it was already applied)', { where: { kind: 'batch' } }));
    const obstacles = finalModel.obstacleRects.length + finalModel.obstaclePolygons.length;
    if (net.created.some((e) => e.kind === 'rect' || e.kind === 'polygon') && obstacles > OBSTACLE_LIMIT) {
      diagnostics.push(diag(OPS_CODES.W_MAP_LIMIT, `the map has ${obstacles} obstacles (budget ${OBSTACLE_LIMIT})`, { where: { kind: 'map' }, hint: 'use fewer, larger shapes; the server unions all of them at startup' }));
    }
    if (net.created.some((e) => e.kind === 'decor') && finalModel.decor.length > DECOR_WARN) {
      diagnostics.push(diag(OPS_CODES.W_MAP_LIMIT, `the map has ${finalModel.decor.length} decor objects (budget ${DECOR_WARN}; more than the limit of 1500 is a validation error)`, { where: { kind: 'map' }, hint: 'use fewer, larger props; the client draws every one' }));
    }
    return {
      ok: true,
      model: finalModel,
      extras: finalExtras,
      diagnostics: aggregateByCode(diagnostics),
      diff: summarizeDiff(net),
      ops: records,
      aliases: aliasSummaries(finalModel, refs),
      notes,
      orphans: orphans.map(({ tag, genOp, genRev, shapes }) => ({ tag, op: genOp, rev: genRev, shapes })),
      pruned,
      stats: { ops: batch.ops.length, created: net.created.length, changed: net.changed.length, deleted: net.deleted.length, vertices: verticesTotal, territoryPolicy: policy.text },
    };
  } catch (err) {
    const pending = current ? current.diagnostics : [];
    if (err instanceof AgentError) {
      return { ok: false, diagnostics: [...diagnostics, ...pending, errorToDiagnostic(err), ...(err.diagnostics ?? [])] };
    }
    log(`internal error in ops[${current ? current.index : '?'}]: ${err && err.stack ? err.stack : err}`);
    const where = current ? { kind: 'op', index: current.index, name: current.opName } : { kind: 'internal' };
    return { ok: false, diagnostics: [...diagnostics, ...pending, diag('CLI-006', `internal error${current ? ` in ops[${current.index}] ${current.opName}` : ''}: ${asciiSafe(err && err.message ? err.message : err)}`, { where, hint: 'this is a bug in map-agent, not in the batch; report it with the batch file' })] };
  }
}
