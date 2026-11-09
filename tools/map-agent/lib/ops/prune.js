// Orphaned features: what a batch used to produce and no longer does.
//
// Re-applying a batch replaces the features it names and "leaves alone what you do not re-create". When the batch is edited so
// that it makes fewer features, the old ones stay and overlap the new ones. Every feature remembers the batch label that made
// it (group.genBatch, feature.js), so an apply of a batch with the same label can tell which features of that label it did
// not produce this time: it reports them (OPS-118) or, with the batch header "prune": true, deletes them in the same
// transaction (OPS-119). Only a batch with a label of its own is judged (batch.explicitLabel): a synthetic label such as
// "apply 3 ops" says nothing about which batch made a feature.

import { AgentError } from '../kernel/errors.js';
import { iterShapes } from '../doc/shapes.js';
import { snapshotModel, diffSnapshots } from '../doc/diff.js';
import { OpContext } from './context.js';
import { dropEmptyFeatureGroups, isOwnedChild, subtreeGroups } from './feature.js';
import { nameSets, countSpawn, checkContract } from './guards.js';
import { referencePoint } from './transform.js';
import { OPS_CODES } from './codes.js';

/**
 * @typedef {object} Orphan
 * @property {string} tag
 * @property {string} groupId
 * @property {string[]} groupIds the feature's group and the groups of the children its op made (ctx.part): they go together
 * @property {string|null} genOp
 * @property {number|null} genRev
 * @property {number} shapes how many shapes the feature has now (with the children its op made)
 * @property {string[]} memberIds
 */

/**
 * Features of an earlier apply of the batch's label that this batch does not produce. A child feature the producing op made itself
 * (tag `parent~label`) is judged by its parent: it is an orphan only together with it. Children ADOPTED under an orphan are not the
 * batch's to delete (a hand-made dressing hung under a camp): they stay, and the engine reports that they lost their parent.
 * @param {import('../bridge/editorBridge.js').MapModel} model the model after the ops ran
 * @param {{ label: string, explicitLabel?: boolean }} batch
 * @param {Set<string>} producedTags the `as` of every creating op of the batch
 * @returns {Orphan[]}
 */
export function findOrphans(model, batch, producedTags) {
  if (!batch.explicitLabel) return [];
  return model.groups
    .filter((g) => typeof g.genTag === 'string' && g.genBatch === batch.label && !isOwnedChild(g) && !producedTags.has(g.genTag))
    .map((g) => {
      const nodes = subtreeGroups(model, g.genTag, { owned: true });
      const memberIds = [...new Set(nodes.flatMap((n) => n.memberIds))];
      return { tag: g.genTag, groupId: g.id, groupIds: nodes.map((n) => n.id), genOp: g.genOp ?? null, genRev: g.genRev ?? null, shapes: memberIds.length, memberIds };
    });
}

/** "tag-a (3 shapes), tag-b (1 shape)": the first few features of a list. @param {{ tag: string, shapes: number }[]} features */
export function listFeatures(features, limit = 8) {
  const shown = features.slice(0, limit).map((f) => `${f.tag} (${f.shapes} shape${f.shapes === 1 ? '' : 's'})`).join(', ');
  return features.length > limit ? `${shown}, and ${features.length - limit} more` : shown;
}

/** Where a feature sits, for a diagnostic: its first member's reference point. @param {Orphan} orphan */
export function featureWhere(model, orphan) {
  const members = new Set(orphan.memberIds);
  const view = [...iterShapes(model)].find((s) => members.has(s.id));
  const at = view ? referencePoint(view) : null;
  return { kind: 'batch', name: orphan.tag, ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) };
}

/**
 * Deletes the orphaned features (shapes and groups) inside the transaction. The naming contract and the name lock judge it
 * like an explicit shape.delete: pruning a zone/point that existed before the batch is OPS-013.
 * @param {object} args
 * @param {import('../bridge/editorBridge.js').MapModel} args.model
 * @param {Orphan[]} args.orphans
 * @param {object} args.context what OpContext needs (territory, territoryError, policy, refs, batchAliases, baseNames) plus `index`
 */
export function pruneOrphans({ model, orphans, context }) {
  const ctx = new OpContext({ ...context, model, opName: 'prune', as: undefined, seedKey: 'prune', confirm: false, prefix: 'prune: ' });
  const before = { names: nameSets(model), spawn: countSpawn(model) };
  const snapBefore = snapshotModel(model);
  for (const o of orphans) {
    for (const id of o.memberIds) model.removeById(id);
    for (const groupId of o.groupIds ?? [o.groupId]) model.removeGroup(groupId);
  }
  dropEmptyFeatureGroups(model);
  try {
    checkContract(ctx, diffSnapshots(snapBefore, snapshotModel(model)), before);
  } catch (err) {
    if (err instanceof AgentError && err.code === OPS_CODES.E_NAME_LOCKED) {
      throw new AgentError(OPS_CODES.E_NAME_LOCKED, err.message, {
        where: err.where,
        hint: 'the features this batch no longer produces include a zone/point that existed before it: add its op back, or delete it on purpose with {"op":"shape.delete","target":{"tag":"..."},"force":true} (and update the Google Sheet rows and tests that use the name), then apply again',
      });
    }
    throw err;
  }
}
