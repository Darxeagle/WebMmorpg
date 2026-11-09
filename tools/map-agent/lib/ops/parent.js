// Which feature does a value name? Used for the `parent` of a creating op and of feature.adopt: the feature a new (or moved) feature is hung under.
//
// A value is one of
//   "@tag" / "tag"       the tag of a feature: the `as` of an earlier creating op of this batch, or of an earlier apply
//   anything else        a target ("@Camp A" = a zone/point name, a selector, a shape id, an alias made by select/edit): the shapes it
//                        names must all be members of ONE feature, and that feature is meant
// Features that a LATER op of the batch re-creates are invisible (the same rule as every other reference), so a batch that names a parent it
// only creates further down fails the same way on its first apply and on every re-run.

import { parseRef } from './refs.js';
import { OPS_CODES } from './codes.js';

/**
 * The feature group `value` names.
 * @param {import('./context.js').OpContext} ctx
 * @param {unknown} value a tag, a reference or a target (selectors.js)
 * @param {string} rel param path for messages ("parent")
 * @param {{ code?: string }} [opts] the error code (default OPS-182, E_PARENT)
 * @returns {object} the group (a MapModel group with a genTag)
 */
export function resolveFeatureGroup(ctx, value, rel, { code = OPS_CODES.E_PARENT } = {}) {
  const byTag = (tag) => ctx.model.groups.find((g) => g.genTag === tag && !ctx.hiddenTags.has(g.genTag)) ?? null;
  if (typeof value === 'string') {
    const ref = value.startsWith('@') ? parseRef(value) : null;
    if (ref && ref.prop === null) {
      const group = ctx.refs.has(ref.name) && !ctx.refs.isFeature(ref.name) ? null : byTag(ref.name); // an alias of select/edit names shapes, not a feature
      if (group) return group;
    } else if (!value.startsWith('@')) {
      const group = byTag(value);
      if (group) return group;
    }
  }
  const shapes = ctx.select(value, rel, { allowEmpty: false });
  const tags = new Set();
  const loose = [];
  for (const s of shapes) {
    const group = typeof s.raw.groupId === 'string' ? ctx.model.groups.find((g) => g.id === s.raw.groupId) : null;
    if (group && typeof group.genTag === 'string') tags.add(group.genTag);
    else loose.push(s);
  }
  if (loose.length > 0 || tags.size !== 1) {
    const what = loose.length > 0 ? `${loose.length} of the ${shapes.length} shape(s) it names are not part of a feature` : `it names shapes of ${tags.size} different features (${[...tags].slice(0, 4).join(', ')})`;
    ctx.fail(code, `${rel}: cannot find the one feature this means: ${what}`, {
      hint: 'give the parent as "@tag" (the "as" of the op that made it), or use a zone/point name or selector whose shapes all belong to one feature; a shape that is not in a feature can be made one with feature.adopt',
    });
  }
  const tag = [...tags][0];
  return byTag(tag) ?? ctx.model.groups.find((g) => g.genTag === tag);
}
