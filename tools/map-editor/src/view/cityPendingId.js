// A city-typed Voronoi cell with no MapModel.groups entry yet (nothing generated there so far — see
// cityGenerator.generateCity's own "first run" case) has nothing real to select: no group id, no shape
// id, `map.findById`/`kindOf` both return nothing for it. Round 2 still needs the Gameplay tree's
// "Generate City" row (see GameplayTreeAdapter) to be selectable, so InspectorView can show its params
// form the exact same way a real city group's own node does (see InspectorView._renderCityForm) — one
// selection mechanism (ToolController.selectedId) covers both cases instead of a second parallel
// "selectedGroupId"/"selectedCellIndex" concept living alongside it.
//
// This is that mechanism: a synthetic string id, opaque to everything except InspectorView (which
// parses it back out) and GameplayTreeAdapter (which mints it) — never collides with a real
// crypto.randomUUID() shape/group id, and every other consumer of `selectedId` (CanvasView's
// _drawSelection, MapModel.findById/kindOf) already degrades gracefully to "nothing found" for an
// unrecognized id, so nothing elsewhere needs to know this format exists at all.
//
// Built on the shared pendingId.js primitive (Round 3 — Glade needed the identical mechanism under its
// own prefix, see gladePendingId.js) — this file just fixes City's own prefix and re-exports concretely
// named functions, so every existing call site keeps importing `cityPendingId`/`parseCityPendingId`
// unchanged.
import { makePendingId, parsePendingId } from './pendingId.js';

const PREFIX = 'city-pending:';

export function cityPendingId(cellIndex) {
  return makePendingId(PREFIX, cellIndex);
}

// Returns the cell index encoded in `id`, or null if `id` isn't one of these synthetic ids at all.
export function parseCityPendingId(id) {
  return parsePendingId(PREFIX, id);
}
