import { Emitter } from '../../core/emitter.js';
import { computeGroundTargetPreview } from '../../logic/skillUiMath.js';
import { slotForKey, keyLabelAt } from '../../logic/hotbarKeys.js';
import { HotbarModel } from '../../model/hotbarModel.js';
import { t } from '../../i18n/index.js';

export { slotForKey };

// Skill activation: hotbar clicks / number keys, plus the two-step aim flow for ground-targeted skills. Dispatches by
// each skill's own requiresTarget / isGroundTargeted flags from the SkillCatalog (state.hotbar):
//   - a targeted skill reuses whatever is selected (the same target auto-attack uses) or flashes "No target";
//   - a plain self / around-self skill casts immediately;
//   - a ground-targeted skill arms an aiming reticle instead (see confirmAim / cancelAim);
//   - a skill the character has not learned sends nothing: a locked slot flashes the level it opens at.
// There is deliberately no client-side cooldown or mana check (as in Godot): the cast goes out and the server answers a
// refusal with CastInterrupted, which the combat handler turns into the "Skill on cooldown" / "Not enough mana" flash.
// Port of hotbar_controller.gd.
//
// Event: 'aim_changed' - the armed ground skill or the reticle preview changed (the world view redraws the reticle).

export class HotbarController extends Emitter {
    /**
     * @param {import('../../model/gameState.js').GameState} state
     * @param {import('../../net/commands.js').GameCommands} commands
     * @param {{now: () => number}} clock the server clock
     */
    constructor(state, commands, clock) {
        super();
        this._state = state;
        this._commands = commands;
        this._clock = clock;
        /** The SkillCatalog entry itself (not just its id): the aiming preview needs its radius every pointer move. */
        this.pendingSkill = null;
        /** { x, y, radius } of the aiming reticle in world space, null while not aiming. */
        this.preview = null;
    }

    isAiming() {
        return this.pendingSkill != null;
    }

    /** The templateId of the slot a key presses (counted among the DISPLAYED skills); 0 when the key is not a hotbar key or its slot is empty. */
    templateForKey(key) {
        const index = slotForKey(key);
        const shown = this._state.hotbar.displayedSkills();
        return index < 0 || index >= shown.length ? 0 : Number(shown[index].templateId ?? 0);
    }

    /** The label ('1'..'0') of the key that casts a skill; '' when the skill has no slot or its slot has no key. */
    keyLabelFor(templateId) {
        return keyLabelAt(this._state.hotbar.slotIndex(templateId));
    }

    isManualSkill(templateId) {
        return this._state.hotbar.isManualSkill(templateId);
    }

    /**
     * Presses a hotbar slot (click, tap or number key). `force`: true if Ctrl or Shift was held at the moment of THIS
     * activation; OR'd with the target's own remembered force flag so either gesture works.
     *
     * In the joystick scheme pressing the slot of the ground skill that is already armed CANCELS the aim instead of
     * arming it again (a touch player has no right-click or Escape). The mouse scheme keeps re-arming.
     */
    press(templateId, force = false) {
        const state = this._state;
        const skill = state.hotbar.getSkill(templateId);
        if (!skill) return;
        if (!state.hotbar.isLearned(templateId)) {
            // A locked slot still takes presses: it answers with the level it opens at and sends nothing.
            const level = state.hotbar.lockedLevel(templateId);
            if (level > 0) state.hotbar.flash(HotbarModel.unlockText(level));
            return;
        }
        const retap = state.controls.isJoystick() && this.isAiming() && Number(this.pendingSkill.templateId ?? 0) === templateId;
        this.cancelAim();
        if (retap) return;

        if (skill.requiresTarget) {
            const targeting = state.targeting;
            if (!targeting.hasTarget()) {
                state.hotbar.flash(t('hotbar.no_target'));
                return;
            }
            this._commands.castSkillStart(templateId, targeting.targetId, null, targeting.targetForce || force);
            return;
        }

        if (skill.isGroundTargeted) {
            this.pendingSkill = skill;
            if (state.controls.isJoystick() && state.selfPlayer) {
                // A touch has no hovering cursor to place the reticle: it starts at the player's feet, so "armed" is visible.
                this.updateAim(state.selfPlayer.positionAt(this._clock.now()));
            } else {
                this.emit('aim_changed');
            }
            return;
        }

        this._commands.castSkillStart(templateId);
    }

    /** Follows the cursor while a ground skill is armed; no-op the rest of the time. `worldPos` is `{x, y}`. */
    updateAim(worldPos) {
        if (!this.isAiming()) return;
        this.preview = computeGroundTargetPreview(this.pendingSkill, worldPos.x, worldPos.y);
        this.emit('aim_changed');
    }

    /**
     * Confirms the armed ground skill at a world point (sent as CastSkillStart.pos, no targetId). Clears the aim
     * optimistically: no waiting on a server round trip to update local UI.
     */
    confirmAim(worldPos) {
        if (!this.isAiming()) return;
        const skill = this.pendingSkill;
        this._clearAim();
        this._commands.castSkillStart(Number(skill.templateId ?? 0), null, worldPos);
    }

    /** Escape / right-click while aiming: cancels without ever sending a cast. */
    cancelAim() {
        if (!this.isAiming() && this.preview == null) return;
        this._clearAim();
    }

    _clearAim() {
        this.pendingSkill = null;
        this.preview = null;
        this.emit('aim_changed');
    }
}
