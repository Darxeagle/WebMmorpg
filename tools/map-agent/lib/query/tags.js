// query `tags`: the features the ops made. Every creating op with `as: "<name>"` leaves a MapModel group whose `genTag` is the name and that
// carries the provenance `genBatch` (label of the batch that made / last replaced it), `genOp` (the op), `genRev` (the revision of that
// apply) - written by the ops track (ops/feature.js), read here DEFENSIVELY: a group without a field (an older map, a hand-made group)
// simply has null there. Answers "what did my batches leave on the map, and which of it does my current batch no longer produce".
//
// Features nest (ops/feature.js): a group may carry `genParent`. Every entry of a feature that hangs under a parent or has children says so (`parent`,
// `children`, `subtreeShapes`), and the result carries `tree`: the matched features nested with their counts, whenever the map has any nesting or
// `tree: true` (the --tree flag) asks for it.

import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import { readBatchJson } from '../cli/batch.js';
import { getOp } from '../ops/library.js';
import { isOwnedChild, childIndex } from '../ops/feature.js';
import { shapesById, boundsOfShapes } from '../doc/shapes.js';
import './codes.js';

const IDS_SHOWN = 8;
const round = (v) => Math.round(v);

/** The string, finite number or null of a possibly missing / malformed provenance field. */
const text = (v) => (typeof v === 'string' && v !== '' ? v : null);
const rev = (v) => (Number.isInteger(v) ? v : null);

/**
 * The tags a batch file produces: the `as` of every op that creates shapes (select / edit ops only alias).
 * @param {string} file
 * @returns {{ label: string, produced: Set<string>, ops: number }}
 */
function readBatchTags(file) {
  const read = readBatchJson(file);
  if (!read.ok) throw new AgentError('QRY-001', read.diagnostics[0]?.message ?? `cannot read ${asciiSafe(file)}`, { where: { kind: 'file', name: file }, hint: '--stale-of takes the path of a batch file' });
  const json = read.json ?? {};
  const label = text(json.label);
  if (label === null) throw new AgentError('QRY-001', `the batch ${asciiSafe(file)} has no label: features remember the label of the batch that made them, so a batch without one cannot be compared`, { where: { kind: 'file', name: file }, hint: 'give the batch a "label" (apply judges leftovers the same way, see OPS-118)' });
  const ops = Array.isArray(json.ops) ? json.ops : [];
  const produced = new Set();
  for (const op of ops) if (op && typeof op.as === 'string' && getOp(op.op)?.kind === 'create') produced.add(op.as);
  return { label, produced, ops: ops.length };
}

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ nameLike?: string, batch?: string, staleOf?: string, limit?: number, offset?: number }} [args]
 *   nameLike: only tags containing this text (case-insensitive); batch: only features of this batch label;
 *   staleOf: path (already resolved) of a batch file: only the features of ITS label that its ops no longer create (what apply reports as OPS-118)
 */
/** Nodes of the whole feature tree: tag -> { shapes, parent, children[] } (shape counts are the members that exist). */
function treeNodes(groups, byId) {
  const nodes = new Map();
  for (const g of groups) {
    if (typeof g.genTag !== 'string' || g.genTag === '') continue;
    const shapes = (Array.isArray(g.memberIds) ? g.memberIds : []).filter((id) => byId.has(id)).length;
    nodes.set(g.genTag, { shapes, parent: typeof g.genParent === 'string' && g.genParent !== '' ? g.genParent : null, children: [] });
  }
  const kidsOf = childIndex(groups);
  for (const [tag, node] of nodes) node.children = [...new Set((kidsOf.get(tag) ?? []).map((k) => k.genTag).filter((t) => t !== '' && nodes.has(t)))].sort();
  return nodes;
}

/** Shapes in the subtree of `tag` (the node and every descendant; cycle-safe). */
function subtreeCount(nodes, tag, seen = new Set()) {
  if (seen.has(tag)) return 0;
  seen.add(tag);
  const node = nodes.get(tag);
  return node.shapes + node.children.reduce((n, c) => n + subtreeCount(nodes, c, seen), 0);
}

/** Most nodes the nested view lists. */
const TREE_CAP = 1000;

export function tags(ctx, { nameLike, batch, staleOf, limit = 200, offset = 0, tree = false } = {}) {
  const groups = Array.isArray(ctx.model.groups) ? ctx.model.groups : [];
  const byId = shapesById(ctx.shapes);
  const nodes = treeNodes(groups, byId);
  let compare = null;
  if (staleOf !== undefined) compare = readBatchTags(staleOf);
  const like = nameLike ? String(nameLike).toLowerCase() : null;
  const features = [];
  let otherGroups = 0;
  for (const g of groups) {
    if (typeof g.genTag !== 'string' || g.genTag === '') {
      otherGroups++;
      continue;
    }
    const batchLabel = text(g.genBatch);
    if (like && !g.genTag.toLowerCase().includes(like)) continue;
    if (batch !== undefined && batchLabel !== batch) continue;
    // a child the producing op made itself (tag `parent~part`) is judged by its parent, exactly as apply does (OPS-118): never listed as stale on its own
    if (compare && (batchLabel !== compare.label || compare.produced.has(g.genTag) || isOwnedChild(g))) continue;
    const members = (Array.isArray(g.memberIds) ? g.memberIds : []).map((id) => byId.get(id)).filter(Boolean);
    const kinds = {};
    for (const m of members) kinds[m.kind] = (kinds[m.kind] ?? 0) + 1;
    const b = boundsOfShapes(members);
    const node = nodes.get(g.genTag);
    features.push({
      tag: g.genTag,
      groupId: g.id,
      shapes: members.length,
      listedMembers: Array.isArray(g.memberIds) ? g.memberIds.length : 0,
      kinds: Object.fromEntries(Object.entries(kinds).sort(([a], [c]) => (a < c ? -1 : 1))),
      ids: members.slice(0, IDS_SHOWN).map((m) => m.id),
      idsMore: Math.max(0, members.length - IDS_SHOWN),
      op: text(g.genOp),
      batch: batchLabel,
      rev: rev(g.genRev),
      bbox: b ? { minX: round(b.minX), minY: round(b.minY), maxX: round(b.maxX), maxY: round(b.maxY) } : null,
      // the tree, only for the features that are part of one
      ...(node && node.parent !== null ? { parent: node.parent, ...(nodes.has(node.parent) ? {} : { parentMissing: true }) } : {}),
      ...(node && node.children.length > 0 ? { children: node.children, subtreeShapes: subtreeCount(nodes, g.genTag) } : {}),
    });
  }
  features.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const batches = {};
  for (const f of features) {
    const key = f.batch ?? '(no batch recorded)';
    batches[key] = { features: (batches[key]?.features ?? 0) + 1, newestRev: Math.max(batches[key]?.newestRev ?? 0, f.rev ?? 0) || null };
  }
  const out = {
    total: features.length,
    otherGroups,
    batches: Object.fromEntries(Object.entries(batches).sort(([a], [b]) => (a < b ? -1 : 1))),
    offset,
    limit,
    tags: features.slice(offset, offset + limit),
  };
  if (tree || features.some((f) => f.parent !== undefined || f.children !== undefined)) {
    // the nested view of the MATCHED features: a feature whose parent is not among them is a root of this view. With a text filter (--like) a matching feature keeps ALL its
    // descendants in the view, also the ones whose own tag does not contain the text (an adopted child `east-embers` under `camp-e`): the subtree counts say they exist
    const matched = new Map(features.map((f) => [f.tag, f]));
    const inView = new Set(matched.keys());
    if (like) {
      const addBelow = (tag) => {
        for (const c of nodes.get(tag)?.children ?? []) {
          if (inView.has(c)) continue;
          inView.add(c);
          addBelow(c);
        }
      };
      for (const tag of matched.keys()) addBelow(tag);
    }
    const opOf = new Map(groups.filter((g) => typeof g.genTag === 'string').map((g) => [g.genTag, text(g.genOp)]));
    const entryOf = (tag) => matched.get(tag) ?? { tag, shapes: nodes.get(tag).shapes, op: opOf.get(tag) ?? null };
    let count = 0;
    const build = (f, path) => {
      count++;
      const kids = (nodes.get(f.tag)?.children ?? []).filter((c) => inView.has(c) && !path.has(c));
      return {
        tag: f.tag,
        shapes: f.shapes,
        subtreeShapes: subtreeCount(nodes, f.tag),
        ...(f.op ? { op: f.op } : {}),
        children: count >= TREE_CAP ? [] : kids.map((c) => build(entryOf(c), new Set([...path, c]))),
      };
    };
    const parentOf = (tag) => nodes.get(tag)?.parent ?? null;
    out.tree = features.filter((f) => parentOf(f.tag) === null || !inView.has(parentOf(f.tag))).map((f) => build(f, new Set([f.tag])));
    if (count >= TREE_CAP) out.treeTruncated = true;
  }
  if (compare) out.staleOf = { batch: compare.label, ops: compare.ops, produced: compare.produced.size, stale: features.length };
  return out;
}
