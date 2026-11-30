// The skill bar: one Slot per DISPLAYED skill (HotbarModel.displayedSkills: the learned ones and the ones still locked until a level, in TemplateId
// order; the key label is the key of the slot's position, logic/hotbarKeys.js; the world input binds the keys; a locked slot is dimmed and
// reads "Lv. N"; a SkillLearned, a discovery and an achievement each show a 3 s toast; the gui stacks up to 3), the "auto" mark on the skills Auto-battle may cast and the armed state of a ground skill. Port of ui/hud/hotbar.js.
// The slots sit in a wrapping, centred Flow: 17 slots wrap to 3 rows on a 384 CSS px phone and fit in one row on a wide screen.
//
// A press (pointer DOWN, not release) calls `onSkill(templateId, force)` (force = Ctrl / Shift held). The cooldown is kept by the Slot (a shade and
// the seconds, counted down by the gui's own update); this bar only notices a NEW cooldown anchor in the model (`hotbarModel.cooldownStart`, which
// has no event) by polling it ~20x a second while the bar is active, and resyncs a running slot when it drifted more than 250 ms from the server
// clock (a hidden tab, a long frame). Nothing is rebuilt per frame. The 1.5 s feedback line ("No target", "Not enough mana") is the gui's toast.
//
//   const bar = createHotbar({ state, clock, onSkill, flash });   mount bar.widget (a Flow: set its width to the usable width);
//   bar.setArmed(templateId | null)   bar.setActive(bool)   bar.tick()   bar.slotCount()   bar.dispose()
//   bar.setVertical(on, maxH)   the portrait arrangement: ONE column of slots standing on the bottom edge of a box maxH UI px high (a second column
//                               starts to its right when the skills do not fit); the width follows the content. false = the wrapping centred row again.

import { Flow } from '../core/widget.js';
import { Slot } from '../render/slot.js';
import { skillMetaText } from '../../logic/skillUiMath.js';
import { keyLabelAt } from '../../logic/hotbarKeys.js';
import { num } from '../../logic/fmt.js';
import { discoveryToast, achievementToast } from '../../logic/discoveryText.js';
import { AutoMode } from '../../model/controlSettings.js';
import { HotbarModel } from '../../model/hotbarModel.js';
import { createBinds } from './binds.js';
import { t } from '../../i18n/index.js';

export const FLASH_MS = 1500;
/** How long the "New skill: ..." toast stays up. */
export const SKILL_TOAST_MS = 3000;

/** "New skill: <name>!" (no key hint: the phone client has no number keys to name). */
export function skillToastText(skillName) {
    return t('hotbar.skill_learned', { name: skillName });
}
const POLL_MS = 50;
const RESYNC_MS = 250;

/**
 * The tooltip content of a skill slot: { name, meta: "20 mana . cooldown 3.0s . range 150", lines } (lines come from the server).
 * `lockedLevel` > 0 (a skill not learned yet) puts "Unlocks at level N" in front of the meta.
 */
export function skillTooltip(skill, lockedLevel = 0) {
    let meta = skillMetaText(skill, { withRange: true });
    if (lockedLevel > 0) {
        const unlock = HotbarModel.unlockText(lockedLevel);
        meta = meta === '' ? unlock : `${unlock} · ${meta}`;
    }
    return { name: String(skill.name ?? ''), meta, lines: Array.isArray(skill.tooltipLines) ? skill.tooltipLines : [] };
}

class HotbarFlow extends Flow {
    constructor(o, owner) {
        super(o);
        this.owner = owner;
        this._acc = POLL_MS;
    }

    onUpdate(dtMs) {
        if (!this.owner.active) return false;
        this._acc += dtMs;
        if (this._acc >= POLL_MS) {
            this._acc = 0;
            this.owner.tick();
        }
        return true;
    }
}

export function createHotbar({ state, clock, onSkill, flash = null, skillToast = null }) {
    const binds = createBinds();
    const model = state.hotbar;
    const controls = state.controls;
    const owner = { active: false, tick: () => tick() };
    const flow = new HotbarFlow({ dir: 'row', gap: 2, wrap: true, justify: 'center', w: 400, name: 'Hotbar' }, owner);
    /** One entry per catalog skill, in slot order: { id, slot, anchor }. */
    const entries = [];
    let armedId = null;

    function rebuild() {
        const skills = model.displayedSkills();
        for (let i = 0; i < skills.length; i++) {
            const skill = skills[i];
            const id = Number(skill.templateId ?? 0);
            const mana = Number(skill.manaCost ?? 0);
            const locked = model.lockedLevel(id);
            let e = entries[i];
            if (!e) {
                const slot = new Slot({});
                e = { id, slot, anchor: undefined, skill };
                slot.setOnPress((ev) => { if (onSkill) onSkill(e.id, Boolean(ev.ctrl || ev.shift)); });
                slot.tooltip = () => skillTooltip(e.skill, e.locked);
                entries.push(e);
                flow.add(slot);
            }
            e.id = id;
            e.skill = skill;
            e.locked = locked;
            if (e.anchor !== undefined) { e.anchor = undefined; e.slot.clearCooldown(); }
            e.slot.setKey(keyLabelAt(i));
            e.slot.setName(String(skill.name ?? ''));
            // A locked slot is dimmed and shows the level it opens at instead of the mana cost.
            e.slot.setLocked(locked);
            e.slot.setCost(locked > 0 ? HotbarModel.unlockLabel(locked) : mana > 0 ? t('hotbar.mana_cost', { mana: num(mana) }) : '');
        }
        while (entries.length > skills.length) {
            const e = entries.pop();
            flow.remove(e.slot, true);
        }
        refreshAuto();
        applyArmed();
        tick();
    }

    function refreshAuto() {
        const show = controls.showsMode(AutoMode.BATTLE);
        for (const e of entries) e.slot.setAuto(show && !(e.locked > 0) && controls.isAutoSkill(e.id));
    }

    function applyArmed() {
        for (const e of entries) e.slot.setArmed(e.id === armedId);
    }

    /** One poll step (also called by tests): picks up new cooldown anchors and resyncs running slots with the clock. */
    function tick() {
        if (entries.length === 0) return;
        const now = clock.now();
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            const cd = model.cooldownStart.get(e.id);
            if (cd !== e.anchor) {
                e.anchor = cd;
                const left = cd ? cd.castStart + cd.cooldownMs - now : 0;
                if (cd && cd.castStart >= 0 && cd.cooldownMs > 0 && left > 0) e.slot.setCooldown(left, cd.cooldownMs);
                else e.slot.clearCooldown();
            } else if (cd && e.slot.cooldownRemaining > 0) {
                const left = cd.castStart + cd.cooldownMs - now;
                if (Math.abs(left - e.slot.cooldownRemaining) > RESYNC_MS) {
                    if (left > 0) e.slot.setCooldown(left, cd.cooldownMs);
                    else e.slot.clearCooldown();
                }
            }
        }
    }

    binds.on(model, 'changed', rebuild);
    binds.on(model, 'flash_requested', (text) => { if (flash) flash(text); });
    binds.on(model, 'skill_learned', (skill) => { if (skillToast) skillToast(skillToastText(skill.name)); });
    // The ceremony lines of the onboarding: a discovery and an achievement toast like a new skill (Godot hotbar.gd _show_ceremony).
    binds.on(state.discovery, 'discovery_unlocked', (entry) => { if (skillToast) skillToast(discoveryToast(entry)); });
    binds.on(state.discovery, 'achievement_unlocked', (entry) => { if (skillToast) skillToast(achievementToast(entry)); });
    binds.on(controls, 'changed', refreshAuto);
    rebuild();

    return {
        widget: flow, entries, tick,
        /** Marks the slot of the armed ground skill (null clears). */
        setArmed(templateId) {
            armedId = templateId === undefined ? null : templateId;
            applyArmed();
        },
        /** The poll runs only while the HUD is on screen. */
        setActive(on) {
            owner.active = Boolean(on);
            if (owner.active) { tick(); flow.requestUpdate(); }
        },
        setVertical(on, maxH = 0) {
            if (on) {
                flow.configure({ dir: 'column', wrap: true, justify: 'end', align: 'start' });
                flow.autoW = true;
                flow.autoH = false;
                if (flow.h !== maxH) flow.setSize(flow.w, maxH);
            } else {
                flow.configure({ dir: 'row', wrap: true, justify: 'center', align: 'start' });
                flow.autoW = false;
                flow.autoH = true;
            }
        },
        slotCount: () => entries.length,
        /** The width of the slots standing in one row (the row is centred in the hotbar, so this is how far from the middle they reach). */
        slotsWidth: () => Math.min(entries.reduce((w, e) => w + e.slot.w, 0) + Math.max(0, entries.length - 1) * 2, flow.w),
        slotFor: (templateId) => (entries.find((e) => e.id === templateId) || {}).slot || null,
        dispose() {
            owner.active = false;
            binds.dispose();
            flow.destroy();
        },
    };
}
