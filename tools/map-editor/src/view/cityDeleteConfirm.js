// Shared confirm-dialog message for deleting a whole city group — used by both the Gameplay tree's
// per-City delete action (GameplayTreeAdapter) and InspectorView's own city-form delete button, so the
// two entry points to the same destructive action can't drift out of sync with each other. Built on the
// shared groupDeleteConfirm.js template (Round 3 — Glade needed the identical message shape, see
// gladeDeleteConfirm.js).
import { groupDeleteConfirmMessage } from './groupDeleteConfirm.js';

export function cityDeleteConfirmMessage(group) {
  return groupDeleteConfirmMessage(group, 'город', 'его');
}
