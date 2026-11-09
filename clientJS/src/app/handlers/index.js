import { registerWorldHandlers } from './worldHandlers.js';
import { registerCombatHandlers } from './combatHandlers.js';
import { registerPlayerHandlers } from './playerHandlers.js';
import { registerDialogHandlers } from './dialogHandlers.js';

export { registerWorldHandlers, registerCombatHandlers, registerPlayerHandlers, registerDialogHandlers };
export { clearTarget } from './shared.js';

/**
 * Registers every game packet handler. `ctx` = { clock, commands } where clock.now() is the server clock in ms and
 * commands is the outgoing packet API (only attackStop / gatherStop are used, for cleanup when a target goes away).
 * Packet types the Godot client ignores (ItemInspected, Fixture*, Machinery*, TrackSignDiscovered, AttackSwingStart,
 * CombatStop) are deliberately not registered.
 */
export function registerAllHandlers(router, state, ctx) {
    registerWorldHandlers(router, state, ctx);
    registerCombatHandlers(router, state, ctx);
    registerPlayerHandlers(router, state, ctx);
    registerDialogHandlers(router, state, ctx);
}
