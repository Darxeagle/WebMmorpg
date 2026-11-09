// Pasture's own version of cityPendingId.js's synthetic-id mechanism — see that file's header comment
// for the full "why". Built on the shared pendingId.js primitive every generator type now shares.
import { makePendingId, parsePendingId } from './pendingId.js';

const PREFIX = 'pasture-pending:';

export function pasturePendingId(cellIndex) {
  return makePendingId(PREFIX, cellIndex);
}

// Returns the cell index encoded in `id`, or null if `id` isn't one of these synthetic ids at all.
export function parsePasturePendingId(id) {
  return parsePendingId(PREFIX, id);
}
