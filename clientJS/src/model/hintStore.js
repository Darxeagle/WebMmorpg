import { Emitter } from '../core/emitter.js';

/** The storage key prefix of one character's hints: `webrpg.hints.<characterId>` (per character, per device). */
export const HINTS_KEY_PREFIX = 'webrpg.hints.';

// The onboarding hints of ONE character: which of them were already shown ("never twice"), whether the player wants them at all, and the one
// that is on screen right now. Plain data with change events, no DOM: app/hintDirector.js decides what to show, gui/hud/hintLine.js draws
// `hint_shown`. Port of hint_store.gd.
//
// Lives in GameState.hints. beginSession(characterId) binds the store to that character's record in the injected storage ({ getItem, setItem },
// localStorage-like, in try/catch: a Telegram WebView or private window may block it) and endSession unbinds it; every change after that is
// saved, loading the stored record is not a change. Without a storage (tests) nothing is persisted.
//
// Events: 'changed' (what is persisted changed: a hint became seen, the switch moved, reset - save it), 'enabled_changed'(enabled),
// 'hint_shown'(id, text), 'hint_ended'.
export class HintStore extends Emitter {
    constructor(storage = null) {
        super();
        /** Whether the player wants hints. */
        this.enabled = true;
        /**
         * Whether a stored record for this character exists. A character without one has never been seen by the hint system; the director
         * then decides whether it is a veteran (level >= 3 or a completed quest).
         */
        this.hasRecord = false;
        this._seen = new Set();
        this._showing = '';
        this._showingText = '';
        this._storage = storage;
        this._key = '';
        this._loading = false;
        if (storage) this.on('changed', () => this._save());
    }

    isSeen(id) {
        return this._seen.has(id);
    }

    /** The seen ids, sorted. */
    seenIds() {
        return [...this._seen].sort();
    }

    markSeen(id) {
        if (this._seen.has(id)) return;
        this._seen.add(id);
        this.hasRecord = true;
        this.emit('changed');
    }

    /** Marks every id seen with a single change (the veteran rule). */
    markAllSeen(ids) {
        let added = false;
        for (const id of ids) {
            if (!this._seen.has(id)) {
                this._seen.add(id);
                added = true;
            }
        }
        if (added || !this.hasRecord) {
            this.hasRecord = true;
            this.emit('changed');
        }
    }

    /** "Reset hints": every hint may show again. A hint that is on screen goes away. */
    resetSeen() {
        this.endHint();
        this._seen.clear();
        this.hasRecord = true;
        this.emit('changed');
    }

    setEnabled(on) {
        const next = Boolean(on);
        if (next === this.enabled) return;
        this.enabled = next;
        if (!next) this.endHint();
        this.hasRecord = true;
        this.emit('enabled_changed', this.enabled);
        this.emit('changed');
    }

    /** The character has been looked at and is not a veteran: from now on it has a record (so the check is not repeated). */
    settle() {
        if (!this.hasRecord) {
            this.hasRecord = true;
            this.emit('changed');
        }
    }

    // --- the hint on screen ------------------------------------------------------------------------------------------------------

    /** The id on screen, or ''. */
    showing() {
        return this._showing;
    }

    showingText() {
        return this._showingText;
    }

    /** `id` goes on screen with `text`, and counts as seen from this moment on. */
    showHint(id, text) {
        this._showing = id;
        this._showingText = text;
        this.markSeen(id);
        this.emit('hint_shown', id, text);
    }

    endHint() {
        if (this._showing === '') return;
        this._showing = '';
        this._showingText = '';
        this.emit('hint_ended');
    }

    // --- persistence -------------------------------------------------------------------------------------------------------------

    toDict() {
        return { seen: this.seenIds(), off: !this.enabled };
    }

    /** Loads a stored record (anything else is "no record"). Fires 'enabled_changed' when the switch moved, never 'changed'. */
    applyDict(d) {
        this.clear();
        const data = d && typeof d === 'object' && !Array.isArray(d) ? d : {};
        this.hasRecord = Object.keys(data).length > 0;
        if (Array.isArray(data.seen)) {
            for (const id of data.seen) if (typeof id === 'string' && id !== '') this._seen.add(id);
        }
        this._setEnabledSilently(!data.off);
    }

    /** Back to a fresh character: nothing seen, hints on, nothing on screen, no record. */
    clear() {
        this.endHint();
        this._seen.clear();
        this.hasRecord = false;
        this._setEnabledSilently(true);
    }

    /** Entering the world with `characterId`: that character's stored record replaces whatever was here (loading saves nothing). */
    bind(characterId) {
        this._key = `${HINTS_KEY_PREFIX}${characterId}`;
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
            this.applyDict(data);
        } finally {
            this._loading = false;
        }
    }

    /** Leaving the world: nothing is saved any more until the next bind(). */
    unbind() {
        this._key = '';
        this.clear();
    }

    _setEnabledSilently(on) {
        if (on === this.enabled) return;
        this.enabled = on;
        this.emit('enabled_changed', on);
    }

    _save() {
        if (!this._storage || this._loading || this._key === '') return;
        try {
            this._storage.setItem(this._key, JSON.stringify(this.toDict()));
        } catch {
            // storage blocked or full: the hint just comes back next time
        }
    }
}
