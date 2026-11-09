// Single-field text editing model for the on-screen keyboard (pure: no Pixi, no DOM, no timers).
//
// Text is handled as an array of code points, so an emoji (a surrogate pair) counts as ONE character for maxLength
// and the caret, and the caret can never split a pair. Grapheme clusters (ZWJ sequences, flags) are several code
// points and count as such.
//
// `caret` is a code point index (0..length); `caretIndex` is the matching UTF-16 offset into `getText()`, which is
// what string slicing / text measuring needs.

export const BULLET = '•';
export const REPEAT_DELAY_MS = 450;
export const REPEAT_INTERVAL_MS = 60;

function passes(filter, ch) {
    if (!filter) return true;
    if (typeof filter === 'function') return !!filter(ch);
    filter.lastIndex = 0; // a /g or /y regex would otherwise remember its position between calls
    return filter.test(ch);
}

/**
 * @param {object} [opts]
 * @param {string} [opts.text] initial text (filtered and truncated like any insert; caret goes to the end)
 * @param {number} [opts.maxLength] maximum length in code points (default unlimited)
 * @param {RegExp|function(string):boolean} [opts.filter] tested against ONE character at a time
 * @param {boolean} [opts.multiline] allow '\n' (otherwise newlines are dropped)
 * @param {boolean} [opts.masked] getDisplay() shows bullets
 */
export function createEditor({ text = '', maxLength = Infinity, filter = null, multiline = false, masked = false } = {}) {
    let chars = [];
    let caret = 0;
    // The most recent single-character insert, for the masked "reveal last char" display.
    let lastInsert = null; // { index, at }
    const listeners = [];

    function accepts(ch) {
        if (ch === '\n') return multiline && passes(filter, ch);
        return passes(filter, ch);
    }

    function emit() {
        for (const fn of listeners.slice()) fn(chars.join(''), editor);
    }

    /** Filtered, truncated code points of `str`. */
    function sanitize(str, room) {
        const out = [];
        for (const ch of String(str ?? '')) {
            if (out.length >= room) break;
            const c = ch === '\r' ? '\n' : ch;
            if (accepts(c)) out.push(c);
        }
        return out;
    }

    const editor = {
        get caret() { return caret; },
        get caretIndex() { return chars.slice(0, caret).join('').length; },
        get length() { return chars.length; },
        get maxLength() { return maxLength; },
        get masked() { return masked; },

        getText() { return chars.join(''); },

        /** Replace the whole text (filtered, truncated); the caret goes to the end. */
        setText(str) {
            const before = chars.join('');
            chars = sanitize(str, maxLength);
            caret = chars.length;
            lastInsert = null;
            if (chars.join('') !== before) emit();
        },

        /**
         * Insert at the caret, char by char (typed key or paste alike): characters the filter rejects are skipped,
         * insertion stops at maxLength. `nowMs` stamps the insert for the masked reveal. Returns how many were added.
         */
        insert(str, nowMs = null) {
            const room = maxLength - chars.length;
            if (room <= 0) return 0;
            const add = sanitize(str, room);
            if (add.length === 0) return 0;
            chars.splice(caret, 0, ...add);
            lastInsert = add.length === 1 && nowMs !== null ? { index: caret, at: nowMs } : null;
            caret += add.length;
            emit();
            return add.length;
        },

        /** Delete the character before the caret. Returns whether anything was deleted. */
        backspace() {
            if (caret === 0) return false;
            chars.splice(caret - 1, 1);
            caret -= 1;
            lastInsert = null;
            emit();
            return true;
        },

        /** Delete the character after the caret. Returns whether anything was deleted. */
        deleteForward() {
            if (caret >= chars.length) return false;
            chars.splice(caret, 1);
            lastInsert = null;
            emit();
            return true;
        },

        /** Move by `delta` characters, or to 'home' / 'end'. The caret is clamped to the text. */
        moveCaret(delta) {
            let next = caret;
            if (delta === 'home') next = 0;
            else if (delta === 'end') next = chars.length;
            else next = Math.min(chars.length, Math.max(0, caret + Math.trunc(delta || 0)));
            if (next === caret) return false;
            caret = next;
            lastInsert = null;
            emit();
            return true;
        },

        /**
         * The text to draw. Masked fields show one bullet per character; with `revealMs > 0` the character typed at
         * `lastInsertAt` stays visible until `nowMs - lastInsertAt >= revealMs` (the caller re-renders with a fresh
         * `nowMs`, this function keeps no timers).
         */
        getDisplay({ nowMs = 0, revealMs = 0 } = {}) {
            if (!masked) return chars.join('');
            const reveal = revealMs > 0 && lastInsert !== null && nowMs - lastInsert.at < revealMs ? lastInsert.index : -1;
            return chars.map((c, i) => (i === reveal ? c : BULLET)).join('');
        },

        /** UTF-16 offset of the caret inside `getDisplay()` (bullets are one unit, a revealed emoji is two). */
        displayCaretIndex(opts) {
            return Array.from(editor.getDisplay(opts)).slice(0, caret).join('').length;
        },

        /** Timestamp (ms) until which the last typed character is revealed, or null when nothing is revealed. */
        revealUntil(revealMs) {
            return masked && revealMs > 0 && lastInsert !== null ? lastInsert.at + revealMs : null;
        },

        submit() {
            return { text: chars.join('') };
        },

        /** Subscribe to text/caret changes; `fn(text, editor)`. Returns an unsubscribe function. */
        onChange(fn) {
            listeners.push(fn);
            return () => {
                const i = listeners.indexOf(fn);
                if (i >= 0) listeners.splice(i, 1);
            };
        },
    };

    chars = sanitize(text, maxLength);
    caret = chars.length;
    return editor;
}

/**
 * Key repeat of a held backspace as a pure function of time. The first repeat fires REPEAT_DELAY_MS after the press,
 * then one every REPEAT_INTERVAL_MS. The caller keeps how many repeats it already fired (`firedCount`).
 * Returns `{ total, count, fire, nextAtMs }`: repeats due so far, repeats still to fire now (`total - firedCount`),
 * whether to fire at all, and when the next repeat falls due.
 */
export function repeatSchedule(pressedAtMs, nowMs, firedCount = 0) {
    const elapsed = nowMs - pressedAtMs;
    const total = elapsed < REPEAT_DELAY_MS ? 0 : 1 + Math.floor((elapsed - REPEAT_DELAY_MS) / REPEAT_INTERVAL_MS);
    const count = Math.max(0, total - firedCount);
    return {
        total,
        count,
        fire: count > 0,
        nextAtMs: pressedAtMs + REPEAT_DELAY_MS + Math.max(total, firedCount) * REPEAT_INTERVAL_MS,
    };
}
