import { Emitter } from '../core/emitter.js';
import { t, tid } from '../i18n/index.js';

/** The auto modes. Auto-battle is the one that runs on the server; Auto-attack is the stand-to-fight mode on this client. */
export const AutoMode = Object.freeze({ OFF: 0, ATTACK: 1, BATTLE: 2 });

/**
 * The one table that says what each auto mode IS (Auto-attack's POLICY - radii, debounce - is the auto-attack
 * controller's tuning; Auto-battle's is the server's). Everything that names or stores a mode reads it: the HUD
 * buttons and the badge (label), the stored file (key) and dropBattle (perSession). Both modes run, and both buttons
 * show, in either control scheme (mouse or joystick).
 *   labelId       the string id of what the player reads: the button, the badge ('' for OFF; read it with labelOf)
 *   key           the value stored - only for a mode that is stored (not perSession)
 *   perSession    dropped on entering or leaving the world (dropBattle); it is never stored: written as OFF and
 *                 never comes back switched on by itself
 */
export const MODES = Object.freeze({
    [AutoMode.OFF]: Object.freeze({ labelId: '', key: 'off', perSession: false }),
    [AutoMode.ATTACK]: Object.freeze({ labelId: tid('mode.attack'), key: 'attack', perSession: false }),
    [AutoMode.BATTLE]: Object.freeze({ labelId: tid('mode.battle'), key: null, perSession: true }),
});

export const SCHEME_MOUSE = 'mouse';
export const SCHEME_JOYSTICK = 'joystick';

/** The player-facing name of a mode ("Auto-attack", "Auto-battle"; '' for OFF and anything unknown). */
export function labelOf(mode) {
    const id = MODES[mode]?.labelId ?? '';
    return id === '' ? '' : t(id);
}

/** The mode that is written to storage for `mode`: itself, unless it is per-session (then OFF). */
function stored(mode) {
    return MODES[mode].perSession ? AutoMode.OFF : mode;
}

/** The mode a stored `autoMode` value names: only a stored mode comes back (anything else is OFF). */
function storedMode(value) {
    if (typeof value === 'string') {
        for (const mode of [AutoMode.OFF, AutoMode.ATTACK, AutoMode.BATTLE]) {
            if (!MODES[mode].perSession && MODES[mode].key === value) return mode;
        }
    }
    return AutoMode.OFF;
}

/** The storage key the preferences live under. */
export const STORAGE_KEY = 'webrpg.controls';

// How the player drives the character: the control scheme (mouse or on-screen joystick), the auto mode (off /
// Auto-attack / Auto-battle) and which hotbar skills Auto-battle may use. Plain data with change events. Port of
// control_settings.gd.
//
// Lives in GameState.controls and is NOT reset by beginSession / endSession (it is the player's, not the character's),
// except that Auto-battle never survives entering or leaving the world (dropBattle). Auto-battle is the one mode that
// does not run here: it is a driver on the server, and `autoMode === BATTLE` is only this client's idea of whether it
// is on (the Auto-battle link keeps the two in step).
//
// Persistence: pass an injected storage ({ getItem(key), setItem(key, value) }, e.g. window.localStorage or a fake) and
// call loadFromStorage(defaultScheme) once; after that every change is saved. All storage access is in try/catch (a
// Telegram WebView can block it); without a storage nothing is persisted.
//
// Events: 'changed' (exactly once per mutation that actually changed something, after the specific event),
// 'scheme_changed'(scheme), 'auto_mode_changed'(mode), 'auto_skills_changed',
// 'per_session_mode_dropping'(mode) - dropBattle is about to switch a per-session mode off because the world is being
// entered or left, NOT because the player did; emitted just before the change, so whoever owns the real thing behind
// that mode (the server-side driver) can forget it silently instead of telling the server to stop.
export class ControlSettings extends Emitter {
    constructor(storage = null, key = STORAGE_KEY) {
        super();
        this.scheme = SCHEME_MOUSE;
        this.autoMode = AutoMode.OFF;
        /** Template ids of the hotbar skills Auto-battle may cast, ascending. */
        this.autoSkills = [];
        this._storage = storage;
        this._key = key;
        this._loading = false;
        if (storage) this.on('changed', () => this._save());
    }

    isJoystick() {
        return this.scheme === SCHEME_JOYSTICK;
    }

    /** The mode that is actually running: the stored one, in either scheme (Auto-attack yields to a stick or a click-walk by hand). */
    effectiveAutoMode() {
        return this.autoMode;
    }

    /** Whether a mode's button (and, for Auto-battle, the "auto" marks on the hotbar) is on screen: every known mode, in either scheme. */
    showsMode(mode) {
        return Boolean(MODES[mode]);
    }

    setScheme(newScheme) {
        if (newScheme !== SCHEME_MOUSE && newScheme !== SCHEME_JOYSTICK) return;
        if (newScheme === this.scheme) return;
        this.scheme = newScheme;
        this.emit('scheme_changed', this.scheme);
        this.emit('changed');
    }

    setAutoMode(mode) {
        if (!MODES[mode] || mode === this.autoMode) return;
        this.autoMode = mode;
        this.emit('auto_mode_changed', this.autoMode);
        this.emit('changed');
    }

    /** The HUD buttons are a radio group: pressing the active mode turns it off, pressing the other one switches to it. */
    toggleAutoMode(mode) {
        this.setAutoMode(this.autoMode === mode ? AutoMode.OFF : mode);
    }

    setAutoSkill(templateId, on) {
        const at = this.autoSkills.indexOf(templateId);
        if (on === (at !== -1)) return;
        if (on) {
            this.autoSkills.push(templateId);
            this.autoSkills.sort((a, b) => a - b);
        } else {
            this.autoSkills.splice(at, 1);
        }
        this.emit('auto_skills_changed');
        this.emit('changed');
    }

    isAutoSkill(templateId) {
        return this.autoSkills.includes(templateId);
    }

    /**
     * Replaces the whole marked list (what the server says it is casting, a stored preference): anything that is not a
     * positive number is dropped, duplicates collapse, the result is ascending - the same cleaning for every source.
     */
    setAutoSkills(ids) {
        const skills = [];
        if (Array.isArray(ids)) {
            for (const entry of ids) {
                if (typeof entry === 'number' && Number.isFinite(entry) && Math.trunc(entry) > 0 && !skills.includes(Math.trunc(entry))) {
                    skills.push(Math.trunc(entry));
                }
            }
        }
        skills.sort((a, b) => a - b);
        if (skills.length !== this.autoSkills.length || skills.some((s, i) => s !== this.autoSkills[i])) {
            this.autoSkills = skills;
            this.emit('auto_skills_changed');
            this.emit('changed');
        }
    }

    /** A per-visit mode (Auto-battle) is dropped by entering or leaving the world; the others (Auto-attack) stay. */
    dropBattle() {
        if (MODES[this.autoMode].perSession) {
            this.emit('per_session_mode_dropping', this.autoMode);
            this.setAutoMode(AutoMode.OFF);
        }
    }

    /** What is persisted. A per-session mode (Auto-battle) is written as OFF: it must never come back on by itself. */
    toDict() {
        return {
            scheme: this.scheme,
            autoMode: MODES[stored(this.autoMode)].key,
            autoSkills: [...this.autoSkills],
        };
    }

    /**
     * Loads stored values (anything not a valid value falls back to the default: `defaultScheme`, OFF, no skills) and
     * fires the usual events for whatever differs from what was set before, so a view that is already bound follows.
     */
    applyDict(d, defaultScheme = SCHEME_MOUSE) {
        const data = d && typeof d === 'object' && !Array.isArray(d) ? d : {};
        const s = data.scheme;
        this.setScheme(s === SCHEME_MOUSE || s === SCHEME_JOYSTICK ? s : defaultScheme);
        this.setAutoMode(storedMode(data.autoMode));
        this.setAutoSkills(data.autoSkills);
    }

    /** Reads the stored preferences (no-op without a storage). Call once, before any view binds. */
    loadFromStorage(defaultScheme = SCHEME_MOUSE) {
        let data = null;
        if (this._storage) {
            try {
                const raw = this._storage.getItem(this._key);
                if (raw) data = JSON.parse(raw);
            } catch {
                data = null;
            }
        }
        this._loading = true;
        try {
            this.applyDict(data, defaultScheme);
        } finally {
            this._loading = false;
        }
    }

    _save() {
        if (!this._storage || this._loading) return;
        try {
            this._storage.setItem(this._key, JSON.stringify(this.toDict()));
        } catch {
            // storage blocked or full: the preference simply is not remembered
        }
    }
}

ControlSettings.AutoMode = AutoMode;
ControlSettings.MODES = MODES;
ControlSettings.SCHEME_MOUSE = SCHEME_MOUSE;
ControlSettings.SCHEME_JOYSTICK = SCHEME_JOYSTICK;
ControlSettings.labelOf = labelOf;
