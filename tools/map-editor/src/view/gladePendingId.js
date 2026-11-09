// Glade's own version of cityPendingId.js's synthetic-id mechanism — see that file's header comment for
// the full "why" (a glade-typed Voronoi cell with no MapModel.groups entry yet has nothing real for
// ToolController.selectedId to point at, so InspectorView's glade-params form is reached via this
// opaque, prefixed id instead, the same way the city form is). Built on the shared pendingId.js
// primitive both kinds now share.
import { makePendingId, parsePendingId } from './pendingId.js';

const PREFIX = 'glade-pending:';

export function gladePendingId(cellIndex) {
  return makePendingId(PREFIX, cellIndex);
}

// Returns the cell index encoded in `id`, or null if `id` isn't one of these synthetic ids at all.
export function parseGladePendingId(id) {
  return parsePendingId(PREFIX, id);
}
