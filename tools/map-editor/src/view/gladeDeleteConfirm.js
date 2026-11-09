// Glade's own version of cityDeleteConfirm.js — see that file's header comment for the full "why".
import { groupDeleteConfirmMessage } from './groupDeleteConfirm.js';

export function gladeDeleteConfirmMessage(group) {
  return groupDeleteConfirmMessage(group, 'поляну', 'её');
}
