// The id invariant of the apply transaction: no id may be carried by two objects of the map (shapes of every array and
// groups share one id space: MapModel.findById / removeById / group membership all look ids up globally). A batch
// that would break it fails as a whole (rolled back, the working copy stays byte-identical): `ok:true` with a corrupt
// map is never acceptable, because validate only finds the damage later (schema.id_duplicate) and undo may be far away.
//
// A map that ALREADY had duplicate ids when the batch started (a hand edit, a file written by an older version) must
// still be editable, so only duplication the batch adds counts: an id whose number of owners grew and is now above 1.

import { duplicateIds } from '../doc/ids.js';
import { asciiSafe } from '../kernel/diagnostics.js';

/**
 * The duplicate-id state of a map before the batch (pass the result of `idBaseline` back to `idViolations`).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {Map<string, number>} id -> owners, only ids with 2+ owners
 */
export function idBaseline(model) {
  return new Map([...duplicateIds(model)].map(([id, owners]) => [id, owners.length]));
}

/**
 * Duplicate ids the batch introduced (or made worse).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {Map<string, number>} baseline from idBaseline before the batch
 * @returns {{ id: string, owners: { kind: string, name: string }[] }[]}
 */
export function idViolations(model, baseline) {
  const out = [];
  for (const [id, owners] of duplicateIds(model)) if (owners.length > (baseline.get(id) ?? 1)) out.push({ id, owners });
  return out;
}

/** "id 7f50... is used by polygon "Wall" and by group "w"" for the first violations. */
export function describeViolations(violations, limit = 3) {
  const list = violations.slice(0, limit).map(({ id, owners }) => `id ${id} is used by ${owners.map((o) => `${o.kind}${o.name ? ` "${asciiSafe(o.name)}"` : ''}`).join(' and by ')}`);
  return list.join('; ') + (violations.length > limit ? `; and ${violations.length - limit} more` : '');
}
