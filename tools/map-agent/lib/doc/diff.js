// Structural diff of a MapModel between two moments, by shape id. Used per op (attribution, guards) and per batch
// (the `apply` result). Built on iterShapes (the one enumeration of map content) plus the groups list.
//
// A shape is CHANGED when its JSON differs, or when its rank among the shapes that exist in both snapshots changed
// inside its array (a reorder; field "order"). Removing an unrelated earlier shape does not mark later ones as
// changed, so replacing a feature in place yields an empty diff.

import { KIND_TO_ARRAY } from '../bridge/editorBridge.js';
import { iterShapes } from '../doc/shapes.js';

/**
 * @typedef {object} Snapshot
 * @property {Map<string, { kind: string, name: string, json: string, array: string }>} shapes
 * @property {Map<string, { name: string, json: string }>} groups
 * @property {Record<string, string[]>} order ids per array in array order
 * @property {{ look: string }} map the map-level fields that an op can change (today: the look)
 */

/** @param {import('../bridge/editorBridge.js').MapModel} model @returns {Snapshot} */
export function snapshotModel(model) {
  const shapes = new Map();
  const order = {};
  for (const s of iterShapes(model)) {
    const array = KIND_TO_ARRAY[s.kind];
    shapes.set(s.id, { kind: s.kind, name: s.name, json: JSON.stringify(s.raw), array });
    (order[array] ??= []).push(s.id);
  }
  const groups = new Map();
  for (const g of model.groups ?? []) groups.set(g.id, { name: g.name ?? '', json: JSON.stringify(g) });
  return { shapes, groups, order, map: { look: typeof model.look === 'string' ? model.look : '' } };
}

function changedFields(aJson, bJson) {
  const a = JSON.parse(aJson);
  const b = JSON.parse(bJson);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/**
 * @typedef {object} DiffEntry
 * @property {string} kind
 * @property {string} id
 * @property {string} name
 * @property {string[]} [fields] changed top-level fields ('order' = moved inside its array)
 *
 * @typedef {object} ModelDiff
 * @property {DiffEntry[]} created
 * @property {DiffEntry[]} changed
 * @property {DiffEntry[]} deleted
 * @property {{ created: number, changed: number, deleted: number }} groups
 * @property {string[]} [map] the map-level fields that changed ('look'); present only when one did
 */

/**
 * @param {Snapshot} a before
 * @param {Snapshot} b after
 * @returns {ModelDiff}
 */
export function diffSnapshots(a, b) {
  /** @type {ModelDiff} */
  const diff = { created: [], changed: [], deleted: [], groups: { created: 0, changed: 0, deleted: 0 } };
  // rank of each shape among the shapes of its array that exist in both snapshots
  const rankOf = (snap, other) => {
    const ranks = new Map();
    for (const [arrayName, ids] of Object.entries(snap.order)) {
      let rank = 0;
      for (const id of ids) if (other.shapes.get(id)?.array === arrayName) ranks.set(id, rank++);
    }
    return ranks;
  };
  const rankA = rankOf(a, b);
  const rankB = rankOf(b, a);
  for (const [id, after] of b.shapes) {
    const before = a.shapes.get(id);
    if (!before) {
      diff.created.push({ kind: after.kind, id, name: after.name });
      continue;
    }
    const fields = before.json === after.json ? [] : changedFields(before.json, after.json);
    if (before.array === after.array && rankA.get(id) !== rankB.get(id)) fields.push('order');
    if (fields.length > 0) diff.changed.push({ kind: after.kind, id, name: after.name, fields });
  }
  for (const [id, before] of a.shapes) if (!b.shapes.has(id)) diff.deleted.push({ kind: before.kind, id, name: before.name });
  for (const [id, after] of b.groups) {
    const before = a.groups.get(id);
    if (!before) diff.groups.created += 1;
    else if (before.json !== after.json) diff.groups.changed += 1;
  }
  for (const id of a.groups.keys()) if (!b.groups.has(id)) diff.groups.deleted += 1;
  const map = Object.keys(b.map ?? {}).filter((k) => (a.map ?? {})[k] !== b.map[k]);
  if (map.length > 0) diff.map = map;
  return diff;
}
