// Shared confirm-dialog MESSAGE TEMPLATE behind cityDeleteConfirm.js/gladeDeleteConfirm.js — both thin
// per-kind wrappers (see either file) so every call site keeps importing a concretely-named function
// (cityDeleteConfirmMessage/gladeDeleteConfirmMessage) rather than passing noun/pronoun strings around
// at each call site. Pulled out once Glade needed the identical "delete a whole generated group" message
// shape City already had (see this repo's "factor out the second call site" convention).
export function groupDeleteConfirmMessage(group, noun, pronoun) {
  return `Удалить ${noun} "${group.name}" вместе со всеми ${pronoun} объектами (${group.memberIds.length})?`;
}
