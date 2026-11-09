// Pasture's own version of cityDeleteConfirm.js — see that file's header comment for the full "why".
import { groupDeleteConfirmMessage } from './groupDeleteConfirm.js';

export function pastureDeleteConfirmMessage(group) {
  return groupDeleteConfirmMessage(group, 'пастбище', 'его');
}
