import { Emitter } from '../core/emitter.js';
import * as read from './read.js';
import { t } from '../i18n/index.js';

/** SkillCatalog `class` values that are not a hotbar skill of the player's (see isManualSkill). */
export const CLASS_COMBAT = 'Combat';
export const CLASS_MONSTER = 'Monster';

// Skill hotbar state: the SkillCatalog (server-sourced, static per session), which of its skills the character has learned
// (LearnedSkills, replaced as a whole whenever it changes) plus each slot's local cooldown-countdown anchor. Port of hotbar_model.gd.
//
// What the bar shows (displayedSkills): a learned skill (usable); a skill with `unlockLevel` > 0 that is not learned yet (a locked
// slot, "Ур. N"); nothing else - a grant-only skill (`unlockLevel` -1) stays hidden until it is learned, and the auto-attack swings
// and monster skills are not the player's to cast. A server that sends no LearnedSkills at all (an older one) leaves the fallback:
// every catalog entry is shown and usable, none locked - the behaviour from before skills unlocked.
//
// A cooldown anchor is set the moment CastStarted arrives for a skill *we* cast: the slot is "on cooldown" until
// castStart + that skill's own cooldownMs elapses, which the hotbar view recomputes every frame with
// logic/skillUiMath.computeCooldownRemaining (timestamp-driven, no countdown timer).
//
// Events: 'changed', 'flash_requested'(text) - brief ephemeral feedback ("No target", "Not enough mana"...),
// 'skill_learned'({ templateId, name, source, level }) - the server announced a newly learned skill (SkillLearned); the toast listens, the
// state itself arrives through learn / setLearned.
export class HotbarModel extends Emitter {
    constructor() {
        super();
        /** SkillCatalog entries sorted by templateId: the hotbar slot order (displayedSkills is the part of it the bar shows). */
        this.skills = [];
        /** templateId -> { castStart, cooldownMs } */
        this.cooldownStart = new Map();
        /** The templateIds the character has learned, ascending. Meaningful only once hasLearnedList() is true. */
        this.learned = [];
        this._hasLearnedList = false;
    }

    setCatalog(entries) {
        const list = Array.isArray(entries) ? entries.filter((e) => e != null) : [];
        list.sort((a, b) => Number(a.templateId ?? 0) - Number(b.templateId ?? 0));
        this.skills = list;
        this.emit('changed');
    }

    /**
     * Replaces the learned set with the server's whole list (ids may arrive as floats). Announces a change only when the set really
     * differs, so the LearnedSkills that follows a SkillLearned does not rebuild the bar a second time.
     */
    setLearned(ids) {
        const list = [];
        if (Array.isArray(ids)) {
            for (const entry of ids) {
                const id = read.intId(entry);
                if (id > 0 && !list.includes(id)) list.push(id);
            }
        }
        list.sort((a, b) => a - b);
        if (this._hasLearnedList && list.length === this.learned.length && list.every((id, i) => id === this.learned[i])) return;
        this._hasLearnedList = true;
        this.learned = list;
        this.emit('changed');
    }

    /**
     * Adds one skill to the learned set (a SkillLearned; the full list follows). No-op before any LearnedSkills arrived: the fallback
     * already treats every skill as learned, and one id must not turn it into a one-skill list.
     */
    learn(templateId) {
        if (!this._hasLearnedList || this.learned.includes(templateId)) return;
        this.learned.push(templateId);
        this.learned.sort((a, b) => a - b);
        this.emit('changed');
    }

    /** SkillLearned: the set is brought up to date, then the toast may run. `p` is { skillId, name, source, level }. */
    noteLearned(p) {
        const id = read.intId(p ? p.skillId : 0);
        if (id <= 0) return;
        this.learn(id);
        let name = read.text(p, 'name');
        if (name === '') name = read.text(this.getSkill(id), 'name');
        this.emit('skill_learned', { templateId: id, name, source: read.text(p, 'source'), level: Math.trunc(read.num(p, 'level')) });
    }

    /** Whether a LearnedSkills packet has arrived since the last clear(); without one every catalog skill counts as learned. */
    hasLearnedList() {
        return this._hasLearnedList;
    }

    isLearned(templateId) {
        if (!this._hasLearnedList) return this.getSkill(templateId) !== null;
        return this.learned.includes(templateId);
    }

    /** The level a not yet learned skill opens at (the slot is shown locked with it); 0 when it is learned, grant-only or unknown. */
    lockedLevel(templateId) {
        if (this.isLearned(templateId)) return 0;
        const skill = this.getSkill(templateId);
        return Math.max(skill ? Math.trunc(read.num(skill, 'unlockLevel')) : 0, 0);
    }

    /** "Unlocks at level N": what a locked slot says when pressed (the flash) and in its tooltip. */
    static unlockText(level) {
        return t('hotbar.unlock_text', { level });
    }

    /** "Lv. N": the short form on a locked slot. */
    static unlockLabel(level) {
        return t('hotbar.unlock_label', { level });
    }

    /**
     * The catalog entries the bar draws, in slot order (the number keys count these): see the header. With a learned list a skill is shown
     * when learned or when it opens at a level; only player skills are ever learned or carry an unlockLevel (the auto-attack swings and
     * monster skills have 0), so no isManualSkill check is needed here.
     */
    displayedSkills() {
        if (!this._hasLearnedList) return this.skills;
        // Slot order: the skills known from the start (unlockLevel 0: Charge) come first, the rest keep the catalog (templateId) order.
        const rank = (s) => (read.num(s, 'unlockLevel') === 0 ? 0 : 1);
        return this.skills
            .filter((s) => this.learned.includes(Number(s.templateId ?? 0)) || read.num(s, 'unlockLevel') > 0)
            .map((s, i) => ({ s, i }))
            .sort((x, y) => rank(x.s) - rank(y.s) || x.i - y.i)
            .map((x) => x.s);
    }

    /** The slot (0-based, among displayedSkills) a skill sits in, -1 when it has none. */
    slotIndex(templateId) {
        return this.displayedSkills().findIndex((s) => Number(s.templateId ?? -1) === templateId);
    }

    /** The catalog entry with this templateId, or null. */
    getSkill(templateId) {
        return this.skills.find((s) => Number(s.templateId ?? -1) === templateId) ?? null;
    }

    /**
     * Whether a skill is one the player casts from the hotbar. The catalog also carries the auto-attack swings (Class
     * "Combat": real casts too, but not the player's choice) and the skills monsters use (Class "Monster": never the
     * player's). An id the catalog does not know counts as not manual.
     */
    isManualSkill(templateId) {
        const skill = this.getSkill(templateId);
        if (!skill) return false;
        const cls = String(skill.class ?? '');
        return cls !== CLASS_COMBAT && cls !== CLASS_MONSTER;
    }

    /** The catalog entries the player casts by hand: `skills` without Combat / Monster ones (learned or not). */
    manualSkills() {
        return this.skills.filter((s) => this.isManualSkill(Number(s.templateId ?? 0)));
    }

    /**
     * The skills the player may use now: the learned manual skills (every manual catalog skill in the fallback). The Settings list of
     * Auto-battle skills shows these.
     */
    usableSkills() {
        return this.manualSkills().filter((s) => this.isLearned(Number(s.templateId ?? 0)));
    }

    startCooldown(templateId, castStart, cooldownMs) {
        this.cooldownStart.set(templateId, { castStart, cooldownMs });
    }

    flash(text) {
        this.emit('flash_requested', text);
    }

    clear() {
        this.skills = [];
        this.learned = [];
        this._hasLearnedList = false;
        this.cooldownStart.clear();
        this.emit('changed');
    }
}

HotbarModel.CLASS_COMBAT = CLASS_COMBAT;
HotbarModel.CLASS_MONSTER = CLASS_MONSTER;
