import { KIND_NPC, KIND_PLAYER, KIND_ITEM, KIND_NODE } from '../../model/worldModel.js';
import { TargetingState } from '../../model/targetingState.js';

// What a click or a tap on the world means. Pure decision logic over the game state + commands: the pointer plumbing
// (the world picker and the ground point under the pointer) feeds it, it decides and acts. Port of
// world_click_controller.gd.
//
// Right-click drives movement and select+attack/interact; left-click is select-only (it never starts an auto-attack),
// EXCEPT while a ground-targeted skill is armed, when left confirms the aim at that point and right cancels it.
// Ctrl or Shift on a right-click is a "force" gesture.
//
// `hit` is `{kind: 'npc'|'player'|'item'|'node', id}` (what the picker found under the pointer) or null; `ground` is the
// server position `{x, y}` under the pointer, or null when it is over the sky / off the map. Moving and aiming need the
// ground; selecting and interacting only need the hit.

/** DOM MouseEvent.button values; the strings 'left' / 'right' are accepted too. */
export const BUTTON_LEFT = 0;
export const BUTTON_RIGHT = 2;

function buttonOf(button) {
    if (button === BUTTON_LEFT || button === 'left') return BUTTON_LEFT;
    if (button === BUTTON_RIGHT || button === 'right') return BUTTON_RIGHT;
    return -1;
}

export class WorldClickController {
    /**
     * @param {import('../../model/gameState.js').GameState} state
     * @param {import('../../net/commands.js').GameCommands} commands
     * @param {import('./targetingController.js').TargetingController} targeting
     * @param {import('./hotbarController.js').HotbarController} hotbar
     */
    constructor(state, commands, targeting, hotbar) {
        this._state = state;
        this._commands = commands;
        this._targeting = targeting;
        this._hotbar = hotbar;
    }

    /** The click with the thing under the pointer already decided (mouse scheme: button 0 = left, 2 = right). */
    handleClickOn(button, hit, ground, force = false) {
        const b = buttonOf(button);
        const h = hit && hit.kind ? hit : null;
        if (this._hotbar.isAiming()) {
            if (b === BUTTON_RIGHT) this._hotbar.cancelAim();
            else if (b === BUTTON_LEFT && ground) this._hotbar.confirmAim(ground);
            return;
        }
        if (b === BUTTON_LEFT) this._leftClick(h);
        else if (b === BUTTON_RIGHT) this._rightClick(h, ground, force);
    }

    /**
     * A finger tap, the touch twin of a click, with the same inputs: the first tap on a thing SELECTS it (left-click
     * semantics: the selection ring for a monster / NPC / player, the interact ring for loot and resource nodes), a tap
     * on what is already selected or ringed ACTS on it (right-click semantics: attack, talk, pick up, gather), and a tap
     * on empty ground clears the selection like a left-click there. A tap never walks (so `ground` reaches a right-click
     * as null), and while a ground skill is armed it confirms the aim there like a left-click does. The only thing
     * decided here is select-or-act ("already selected / ringed?", asked of TargetingState); what a click then MEANS is
     * the click's own rules: every branch ends in handleClickOn.
     */
    handleTapOn(hit, ground, force = false) {
        const h = hit && hit.kind ? hit : null;
        if (this._hotbar.isAiming() || !h) {
            this.handleClickOn(BUTTON_LEFT, h, ground, force);
            return;
        }
        const t = this._state.targeting;
        const selected = t.targetId === h.id && (h.kind === KIND_NPC || h.kind === KIND_PLAYER);
        if (selected || t.isRinged(h.kind, h.id)) {
            this.handleClickOn(BUTTON_RIGHT, h, null, force);
            return;
        }
        this.handleClickOn(BUTTON_LEFT, h, null, force);
        // Loot and resource nodes: a left click clears the selection (they are not selectable), the tap then marks the thing.
        if (h.kind === KIND_ITEM || h.kind === KIND_NODE) {
            this._targeting.setInteract(TargetingState.ringForKind(h.kind), h.id);
        }
    }

    // Any NPC (any kind: the target panel is just informational for a Civilian/Merchant) or another player
    // becomes the current target; anything else (loot, a resource node, empty ground, the sky) clears it.
    _leftClick(hit) {
        if (hit && (hit.kind === KIND_NPC || hit.kind === KIND_PLAYER)) {
            this._targeting.selectTarget(hit.id);
            return;
        }
        this._targeting.clearTarget();
    }

    _rightClick(hit, ground, force) {
        switch (hit ? hit.kind : '') {
            case KIND_NPC:
                this._rightClickNpc(hit.id, force);
                break;
            case KIND_PLAYER:
                // PvP: Ctrl/Shift+right-click force-attacks another player. A plain right-click still selects and sends
                // AttackStart with force=false; the server silently no-ops it unless that player is already Flagged/PK.
                this._targeting.setTarget(hit.id, force);
                break;
            case KIND_ITEM:
                this._targeting.clearTarget();
                this._targeting.setInteract(TargetingState.ringForKind(KIND_ITEM), hit.id);
                this._commands.pickupItem(hit.id);
                break;
            case KIND_NODE:
                // Approach-then-channel is entirely server-driven (the walk-up falls out of the ordinary MoveStart /
                // MoveStop packets), so no client-side pathing here.
                this._targeting.clearTarget();
                this._targeting.setInteract(TargetingState.ringForKind(KIND_NODE), hit.id);
                this._commands.gatherStart(hit.id);
                break;
            default:
                // While the joystick steers, a click on bare ground is not a second steering wheel.
                if (ground && !this._state.stickDriving) this._moveToGround(ground);
        }
    }

    // Plain move: deliberately does NOT clear the combat target/selection (moving away no longer drops whatever is
    // selected for skill-casting; only an explicit left-click elsewhere does). It stops any gather channel and clears
    // the (unrelated) interact ring (TargetingController.beginManualMove).
    _moveToGround(pos) {
        this._targeting.beginManualMove();
        this._commands.moveTo(pos.x, pos.y);
    }

    _rightClickNpc(npcId, force) {
        const npc = this._state.world.npcs.get(npcId);
        switch (npc ? npc.kind : '') {
            case 'Monster':
                this._targeting.setTarget(npcId);
                break;
            case 'Merchant':
            case 'Civilian':
            case 'Guard':
                // Ctrl/Shift overrides the default "talk to it" into a forced attack: it only actually starts a swing
                // server-side for a working NPC or a Guard (a jobless quest-giver ignores it either way). The peaceful
                // branch defers to the server's single InteractNpc decision (it also covers a Merchant that ALSO
                // offers a quest).
                if (force) this._targeting.setTarget(npcId, true);
                else this._interactWithNpc(npcId);
                break;
            default:
                break; // unknown kind: friendly by default, never attackable
        }
    }

    _interactWithNpc(npcId) {
        this._targeting.clearTarget();
        this._targeting.setInteract(TargetingState.ringForKind(KIND_NPC), npcId);
        this._commands.interactNpc(npcId);
    }
}
