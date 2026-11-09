// Shared row-label formatting for the tree adapters (see TreeView.js / GameplayTreeAdapter.js) — used to
// be duplicated between LayersView's own `_row`/`_groupMemberRow` (before Round 2 collapsed both into the
// shared TreeView + per-tab adapters; Round 3 later folded the Visual tab's own adapter into
// GameplayTreeAdapter too). Every kind is nameable
// (see InspectorView's universal Name field) — falls back to a short id fragment for anything not yet
// named (freshly placed, or loaded from an older save with no name field at all).
// `kind` is what MapModel.kindOf(shape.id) says ('decor', 'rect', ...); the caller always has the map, so the label never has to guess it from the fields.
export function labelForShape(shape, kind) {
  // a decor object (see model/decorRegistry.js) is named by its type: "haystack", or "Big stack [haystack]" when it has a name
  if (kind === 'decor') return shape.name ? `${shape.name} [${shape.type}]` : `${shape.type} ${shape.id.slice(0, 4)}`;
  return shape.name ? `${shape.name}${shape.kind ? ` [${shape.kind}]` : ''}` : shape.id.slice(0, 8);
}
