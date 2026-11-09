// Shared synthetic-id primitive behind cityPendingId.js/gladePendingId.js (and any future generator-
// backed cell type) — see either of those files' own header comment for the full "why": a Voronoi cell
// tagged with a generator type but nothing generated into MapModel yet has no real group/shape id for
// ToolController.selectedId to point at, so each generator kind mints its own opaque, prefixed string
// instead. Pulled out here once City and Glade both needed the identical prefix/parse mechanics, rather
// than each kind hand-copying the same two functions (see this repo's "factor out the second call site"
// convention — client/src/view's BuffTooltip/BuffChipRow is the precedent).
export function makePendingId(prefix, cellIndex) {
  return `${prefix}${cellIndex}`;
}

export function parsePendingId(prefix, id) {
  if (typeof id !== 'string' || !id.startsWith(prefix)) return null;
  const cellIndex = Number(id.slice(prefix.length));
  return Number.isFinite(cellIndex) ? cellIndex : null;
}
