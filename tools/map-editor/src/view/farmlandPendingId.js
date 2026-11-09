// Farmland's own version of cityPendingId.js's synthetic-id mechanism — see that file's header comment
// for the full "why" (a farmland-typed Voronoi cell with no MapModel.groups entry yet has nothing real
// for ToolController.selectedId to point at, so InspectorView's zone-list form is reached via this
// opaque, prefixed id instead, the same way the city/glade forms are). Built on the shared pendingId.js
// primitive every generator type now shares.
import { makePendingId, parsePendingId } from './pendingId.js';

const PREFIX = 'farmland-pending:';

export function farmlandPendingId(cellIndex) {
  return makePendingId(PREFIX, cellIndex);
}

// Returns the cell index encoded in `id`, or null if `id` isn't one of these synthetic ids at all.
export function parseFarmlandPendingId(id) {
  return parsePendingId(PREFIX, id);
}
