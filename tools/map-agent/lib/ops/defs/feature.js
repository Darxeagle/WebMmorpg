// The feature tree ops: feature.adopt hangs existing features (or loose shapes) under a parent feature, feature.detach lets a child go.
//
// Features nest (feature.js). A composite op makes its parts as OWNED children of its own feature; anything else can be hung under a feature
// afterwards: a creating op with a `parent` param does it at creation, feature.adopt does it for what already exists (hand-made dressing around
// a camp). A parent target ("@camp", {"tag":"camp"}) means the whole subtree, so shape.move / shape.rotate / shape.delete ... on the parent act
// on every child too, rigidly around one pivot.
//
// Rules (conservative on purpose):
//   - what is adopted is a FEATURE: a target shape that is a member of a feature brings its whole feature along; target shapes that belong to no
//     feature become members of ONE new feature (tag = `as`, default "adopted-<parent>"; an existing feature of that tag under the same parent is extended)
//   - only the top of a targeted subtree is re-parented (its own children stay under it); what already hangs below the parent stays where it is
//   - a child made by a composite op (tag with "~") belongs to that op: it is neither adopted away nor detached (re-run or delete the parent)
//   - a shape that belongs to a plain group made in the editor is refused (it cannot be in two groups)
//   - nothing is created from thin air for the parent: it must be an existing feature

import { collectIds, featureGroupId } from '../../doc/ids.js';
import { OPS_CODES } from '../codes.js';
import { findFeatureGroup, subtreeGroups, isOwnedChild, setGenParent, childIndex } from '../feature.js';
import { resolveFeatureGroup } from '../parent.js';
import * as P from '../params.js';

const TARGET_DOC = 'Which shapes: "@alias", "@tag", a shape id, a selector object ({"kind":"zone","name":"Camp A"}), or an array of those. A feature is named by any of its shapes; "@tag" / {"tag"} means the feature and its children.';

const ids = (shapes) => shapes.map((s) => s.id);

/** The features a list of shape views belongs to: { features: Map<tag, group>, loose: views of shapes in no feature }. A plain editor group is an error. */
function featuresOf(ctx, shapes, what) {
  const groups = new Map(ctx.model.groups.map((g) => [g.id, g]));
  const features = new Map();
  const loose = [];
  for (const s of shapes) {
    const g = typeof s.raw.groupId === 'string' ? groups.get(s.raw.groupId) : undefined;
    if (!g) loose.push(s);
    else if (typeof g.genTag === 'string') features.set(g.genTag, g);
    else ctx.fail(OPS_CODES.E_ADOPT, `target: the ${s.kind}${s.name ? ` "${s.name}"` : ''} belongs to the group "${g.name}" made in the editor, not to a feature (${what})`, { hint: 'a shape cannot be in two groups: dissolve the editor group first, or target shapes that are not grouped', where: { kind: s.kind, id: s.id, name: s.name } });
  }
  return { features, loose };
}

/**
 * A container feature has no shapes of its own, so a target never names it through a shape; it is part of what was targeted when every child it has is.
 * Adds such containers (repeatedly: a container of containers) to `features`.
 */
function withContainers(model, features) {
  const kidsOf = childIndex(model.groups);
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of model.groups) {
      if (typeof g.genTag !== 'string' || g.memberIds.length > 0 || features.has(g.genTag)) continue;
      const kids = kidsOf.get(g.genTag) ?? [];
      if (kids.length > 0 && kids.every((k) => features.has(k.genTag))) {
        features.set(g.genTag, g);
        grew = true;
      }
    }
  }
  return features;
}

/** The features of `features` that are not below another one of them (the tops of the targeted subtrees). */
const topsOf = (features) => [...features.values()].filter((g) => !(typeof g.genParent === 'string' && features.has(g.genParent)));

export const featureOps = [
  {
    name: 'feature.adopt',
    kind: 'edit',
    summary: 'Hang existing features (or loose shapes) under a parent feature, so moving, rotating or deleting the parent acts on them too.',
    description:
      'The parent is an existing feature: "@tag" (the as of an earlier op or apply), or a zone/point name or selector whose shapes all belong to one feature. ' +
      'Target shapes that are members of a feature bring that whole feature along (the top of a targeted subtree is re-parented, its children stay under it); ' +
      'target shapes that belong to no feature become ONE new child feature tagged "as" (default "adopted-<parent>"; an existing feature of that tag under the same parent is extended). ' +
      'Features that already hang below the parent stay where they are, and the parent itself or its ancestors are skipped. Children made by a composite op (tag "parent~part") belong to it and cannot be adopted away. ' +
      'Idempotent: adopting what is already attached changes nothing. Re-running the batch that CREATED a child keeps it attached; replacing the parent re-creates only its own parts and leaves adopted children attached.',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      parent: P.target('The parent feature: "@tag", a zone/point name such as "@Camp A", a selector or a shape id of one of its members.', { required: true }),
    },
    example: { op: 'feature.adopt', as: 'dressing', target: { kind: 'rect', limit: 1 }, parent: { kind: 'zone', limit: 1 } },
    run(ctx, p) {
      const parentGroup = resolveFeatureGroup(ctx, p.parent, 'parent', { code: OPS_CODES.E_ADOPT });
      const parentTag = parentGroup.genTag;
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      const { features: named, loose } = featuresOf(ctx, shapes, 'feature.adopt');
      const model = ctx.model;
      const features = withContainers(model, named);
      const above = new Set([parentTag, ...subtreeGroups(model, parentTag).slice(1).map((g) => g.genTag)]); // the parent and everything below it
      const parentAncestors = new Set();
      for (let g = parentGroup; typeof g?.genParent === 'string' && !parentAncestors.has(g.genParent); g = findFeatureGroup(model, g.genParent)) parentAncestors.add(g.genParent);
      let adopted = 0;
      let below = 0;
      let skipped = 0;
      for (const top of topsOf(features)) {
        if (top.genTag === parentTag || parentAncestors.has(top.genTag)) {
          skipped += 1;
          continue;
        }
        if (top.genParent === parentTag || above.has(top.genTag)) {
          below += 1;
          continue;
        }
        if (isOwnedChild(top)) ctx.fail(OPS_CODES.E_ADOPT, `target: "${top.genTag}" was made by its parent op "${top.genParent}" and cannot be hung under another feature`, { hint: 're-run or delete the feature that made it ("' + top.genParent + '"), or target a feature of your own' });
        setGenParent(top, parentTag);
        adopted += 1;
      }
      let joined = 0;
      if (loose.length > 0) {
        const tag = ctx.as ?? `adopted-${parentTag}`;
        const existing = findFeatureGroup(model, tag);
        const looseIds = ids(loose);
        if (existing) {
          if (existing.genParent !== parentTag) ctx.fail(OPS_CODES.E_ADOPT, `the feature "${tag}" already exists and does not hang under "${parentTag}"`, { hint: 'give the op another "as" for the new feature, or adopt into the feature that exists by targeting its shapes' });
          const have = new Set(existing.memberIds);
          const added = looseIds.filter((id) => !have.has(id));
          if (added.length > 0) model.setGroupMembers(existing.id, [...existing.memberIds, ...added]);
          joined = added.length;
        } else {
          const group = model.addGroup(tag, []);
          group.id = featureGroupId(tag, collectIds(model));
          group.genTag = tag;
          group.genOp = 'feature.adopt';
          model.setGroupMembers(group.id, looseIds);
          setGenParent(group, parentTag);
          joined = looseIds.length;
        }
      }
      const parts = [`adopted ${adopted} feature(s) and ${joined} loose shape(s) under "${parentTag}"`];
      if (below > 0) parts.push(`${below} already below it`);
      if (skipped > 0) parts.push(`${skipped} are the parent or above it (skipped)`);
      return { targets: ids(shapes), summary: parts.join('; ') };
    },
  },

  {
    name: 'feature.detach',
    kind: 'edit',
    summary: 'Release features from their parent: they become top-level features again (nothing moves, nothing is deleted).',
    description:
      'Target shapes name features (a member names its feature; "@tag" names the feature and its children, of which only the top is detached). Features that hang under no parent are left alone. ' +
      'A child made by a composite op (tag "parent~part") belongs to it and cannot be detached.',
    params: { target: P.target(TARGET_DOC, { required: true }) },
    example: { op: 'feature.detach', target: { kind: 'zone', limit: 1 } },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      const features = withContainers(ctx.model, featuresOf(ctx, shapes, 'feature.detach').features);
      let detached = 0;
      for (const top of topsOf(features)) {
        if (typeof top.genParent !== 'string') continue;
        if (isOwnedChild(top)) ctx.fail(OPS_CODES.E_ADOPT, `target: "${top.genTag}" was made by its parent op "${top.genParent}" and cannot be detached`, { hint: 're-run or delete the feature that made it ("' + top.genParent + '")' });
        setGenParent(top, null);
        detached += 1;
      }
      return { targets: ids(shapes), summary: `detached ${detached} feature(s) from their parent` };
    },
  },
];
