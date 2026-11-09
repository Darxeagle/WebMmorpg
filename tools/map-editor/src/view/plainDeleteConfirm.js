// Plain's own version of cityDeleteConfirm.js — see that file's header comment for the full "why".
import { groupDeleteConfirmMessage } from './groupDeleteConfirm.js';

export function plainDeleteConfirmMessage(group) {
  return groupDeleteConfirmMessage(group, 'равнину', 'её');
}
