// On-screen keyboard: layout data and pure helpers (no Pixi, no DOM).
//
// A layout is `{ id, total, rows }`; a row is a list of keys
// `{ id, label, shiftLabel?, type, weight }`. Every row of a layout sums to the same `total`, so the keys of every
// row fill the full keyboard width. Letter layouts (`en`, `ru`) carry both cases on the key (`label` is lower case,
// `shiftLabel` upper case); the symbol pages (`sym`, `sym2`) have no case.
//
// Keyboard state (immutable, every transition returns a new object):
//   { layout: 'en'|'ru'|'sym'|'sym2', letters: 'en'|'ru', shift: boolean, caps: boolean }
// `shift` is one-shot (cleared by the next char), `caps` is the caps lock. `letters` remembers which letter layout
// the symbol pages return to.

import { t } from '../../i18n/index.js';

/** Every row of every layout sums to this many weight units. */
export const ROW_TOTAL = 12;
/** Smallest comfortable key height in UI px; callers size the keyboard with `preferredHeight`. */
export const MIN_KEY_HEIGHT = 40;
/** Default tolerance (UI px) for `hitKey` when the thumb lands in the gap between keys. */
export const DEFAULT_HIT_SLOP = 8;

export const KEY_TYPES = Object.freeze(['char', 'shift', 'backspace', 'lang', 'sym', 'space', 'enter', 'close']);

// ---- builders ----------------------------------------------------------------------------------------------------

function ch(label, shiftLabel) {
    return { type: 'char', label, shiftLabel };
}

function letter(label) {
    return ch(label, label.toUpperCase());
}

/** A letter key that types `alt` on a long press (a small hint is drawn in its corner), like Telegram's e -> yo. */
function letterAlt(label, alt) {
    return { ...letter(label), alt };
}

function special(type, label, fixed) {
    return { type, label, fixed };
}

/** Fixed-width keys keep their `fixed` weight; the remaining width is shared among the others by `flex`. */
function buildRow(layoutId, specs, total) {
    const fixedSum = specs.reduce((sum, s) => sum + (s.fixed ?? 0), 0);
    const flexSum = specs.reduce((sum, s) => sum + (s.fixed === undefined ? (s.flex ?? 1) : 0), 0);
    const unit = flexSum > 0 ? (total - fixedSum) / flexSum : 0;
    return specs.map((s) => {
        const key = {
            id: `${layoutId}:${s.type === 'char' ? s.label : s.type}`,
            label: s.label,
            type: s.type,
            weight: s.fixed ?? (s.flex ?? 1) * unit,
        };
        if (s.shiftLabel !== undefined) key.shiftLabel = s.shiftLabel;
        if (s.alt !== undefined) key.alt = { type: 'char', label: s.alt, shiftLabel: s.alt.toUpperCase() };
        return key;
    });
}

function makeLayout(id, rowSpecs) {
    const rows = rowSpecs.map((specs) => buildRow(id, specs, ROW_TOTAL));
    return { id, total: ROW_TOTAL, rows };
}

const chars = (str) => Array.from(str).map((c) => ch(c));
const letters = (str, alts = {}) => Array.from(str).map((c) => (alts[c] ? letterAlt(c, alts[c]) : letter(c)));

const DIGITS = chars('1234567890');

function bottomRow(sym, lang, comma, dot) {
    return [
        sym,
        lang,
        ch(comma),
        { type: 'space', label: 'space', flex: 4 },
        ch(dot),
        special('enter', '⏎', 1.8),
        special('close', '▼', 1.4),
    ];
}

function letterLayout(id, otherLangLabel, row1, row2, row3, sideW = 1.8, alts = {}) {
    return makeLayout(id, [
        DIGITS,
        letters(row1, alts),
        letters(row2, alts),
        [special('shift', '⇧', sideW), ...letters(row3, alts), special('backspace', '⌫', sideW)],
        bottomRow(special('sym', '?123', 1.8), special('lang', otherLangLabel, 1.4), ',', '.'),
    ]);
}

// ---- layouts -----------------------------------------------------------------------------------------------------

const EN = letterLayout('en', 'RU', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm');
// Telegram's Russian layout: 11 + 11 + 9 letters, shift / backspace as wide as a letter (12 / 11 units), so every letter key is the same width (the old
// 10-letter bottom row with 1.8 side keys squeezed its letters to 0.84). Yo and the hard sign have no key of their own: a long press on the e / the
// soft sign types them.
const RU = letterLayout(
    'ru',
    'EN',
    'йцукенгшщзх', // i18n-ok: the keys of the Russian typing layout, not words
    'фывапролджэ', // i18n-ok: the keys of the Russian typing layout, not words
    'ячсмитьбю', // i18n-ok: the keys of the Russian typing layout, not words
    (ROW_TOTAL - (9 * ROW_TOTAL) / 11) / 2,
    { 'е': 'ё', 'ь': 'ъ' },
);

// Symbol pages: the bottom row has no separate sym key; `ABC` (type lang) returns to the letters.
function symBottom() {
    return [
        special('lang', 'ABC', 1.8),
        ch(','),
        { type: 'space', label: 'space', flex: 4 },
        ch('.'),
        special('enter', '⏎', 1.8),
        special('close', '▼', 1.4),
    ];
}

function symbolPage(id, toggleLabel, rows) {
    return makeLayout(id, [
        rows[0],
        rows[1],
        [special('shift', toggleLabel, 1.8), ...rows[2], special('backspace', '⌫', 1.8)],
        symBottom(),
    ]);
}

const SYM = symbolPage('sym', '=\\<', [
    DIGITS,
    chars('@#$%&-+()/'),
    chars('_*"\':;!?'),
]);
const SYM2 = symbolPage('sym2', '?123', [
    chars('[]{}<>^~|\\'),
    chars('=`€£¥°§×÷±'),
    chars('!?\'":;¿¡'),
]);

export const LAYOUTS = Object.freeze({ en: EN, ru: RU, sym: SYM, sym2: SYM2 });
export const LETTER_LAYOUTS = Object.freeze(['en', 'ru']);

export function getLayout(id) {
    const layout = LAYOUTS[id];
    if (!layout) throw new Error(`unknown keyboard layout: ${id}`);
    return layout;
}

export function isLetterLayout(id) {
    return id === 'en' || id === 'ru';
}

// ---- state transitions -------------------------------------------------------------------------------------------

/** Fresh keyboard state opened on `layoutId` (a symbol page remembers `en` as its letters). */
export function createKeyboardState(layoutId = 'en', lettersId = 'en') {
    getLayout(layoutId);
    return {
        layout: layoutId,
        letters: isLetterLayout(layoutId) ? layoutId : (isLetterLayout(lettersId) ? lettersId : 'en'),
        shift: false,
        caps: false,
    };
}

/**
 * State after a key of `keyType` was pressed.
 *  - char / space: a one-shot shift is consumed.
 *  - shift on letters: off -> shift (one-shot) -> tap again = caps lock -> tap again = off (the double-tap).
 *    On the symbol pages the `shift` key flips between `sym` and `sym2`.
 *  - lang: letters swap en <-> ru; from the symbol pages it goes back to the letters.
 *  - sym: letters -> symbol page 1; symbol pages -> letters.
 *  - anything else (backspace, enter, close, unknown): unchanged.
 */
export function nextLayout(state, keyType) {
    const onLetters = isLetterLayout(state.layout);
    switch (keyType) {
        case 'char':
        case 'space':
            return state.shift ? { ...state, shift: false } : state;
        case 'shift':
            if (!onLetters) return { ...state, layout: state.layout === 'sym' ? 'sym2' : 'sym' };
            if (state.caps) return { ...state, shift: false, caps: false };
            if (state.shift) return { ...state, shift: false, caps: true };
            return { ...state, shift: true };
        case 'lang':
            if (!onLetters) return { ...state, layout: state.letters, shift: false, caps: false };
            return { ...state, layout: state.layout === 'en' ? 'ru' : 'en', letters: state.layout === 'en' ? 'ru' : 'en', shift: false, caps: false };
        case 'sym':
            if (!onLetters) return { ...state, layout: state.letters, shift: false, caps: false };
            return { ...state, layout: 'sym', letters: state.layout, shift: false, caps: false };
        default:
            return state;
    }
}

/** Whether upper-case labels apply in this state. */
export function isUpper(state) {
    return !!(state.shift || state.caps);
}

/** The label to draw on a key in `state` (upper case for char keys that have a `shiftLabel`). */
export function keyLabel(key, state) {
    if (key.type === 'space') return t('keyboard.space'); // the one key labelled with a word; 'RU' / 'EN' / '?123' / 'ABC' are layout codes, not words
    if (key.type === 'char' && key.shiftLabel !== undefined && isUpper(state)) return key.shiftLabel;
    return key.label;
}

/** The string a key types in `state`: its character for char keys, a space for the space bar, otherwise ''. */
export function keyOutput(key, state) {
    if (key.type === 'space') return ' ';
    if (key.type !== 'char') return '';
    return keyLabel(key, state);
}

// ---- geometry ----------------------------------------------------------------------------------------------------

/** Height (UI px) at which every key is at least `minKeyHeight` tall. */
export function preferredHeight(layout, { gap = 4, padding = 4, minKeyHeight = MIN_KEY_HEIGHT } = {}) {
    const rows = layout.rows.length;
    return rows * minKeyHeight + (rows - 1) * gap + 2 * padding;
}

/**
 * Rectangles of all keys, relative to the keyboard's top-left corner. Rows share the height equally; inside a row
 * the keys share the width by weight, so every row fills the width exactly (minus padding and gaps).
 * Returns a flat array of `{ key, x, y, w, h, row, col }`.
 */
export function layoutRects(layout, { width, height, gap = 4, padding = 4 }) {
    const rowCount = layout.rows.length;
    const rowH = (height - 2 * padding - gap * (rowCount - 1)) / rowCount;
    const rects = [];
    layout.rows.forEach((row, r) => {
        const weightSum = row.reduce((sum, k) => sum + k.weight, 0);
        const unit = (width - 2 * padding - gap * (row.length - 1)) / weightSum;
        const y = padding + r * (rowH + gap);
        let x = padding;
        row.forEach((key, c) => {
            const w = key.weight * unit;
            rects.push({ key, x, y, w, h: rowH, row: r, col: c });
            x += w + gap;
        });
    });
    return rects;
}

function distanceToRect(rect, x, y) {
    const dx = Math.max(rect.x - x, 0, x - (rect.x + rect.w));
    const dy = Math.max(rect.y - y, 0, y - (rect.y + rect.h));
    return Math.hypot(dx, dy);
}

/**
 * The key rect under the point, or the nearest one within `slop` px when the point is in a gap or the padding
 * (so a fast thumb never falls between keys). Returns null when nothing is that close.
 */
export function hitKey(rects, x, y, slop = DEFAULT_HIT_SLOP) {
    let best = null;
    let bestDist = Infinity;
    for (const rect of rects) {
        const d = distanceToRect(rect, x, y);
        if (d === 0) return rect;
        if (d < bestDist) {
            best = rect;
            bestDist = d;
        }
    }
    return best && bestDist <= slop ? best : null;
}

// ---- field presets -----------------------------------------------------------------------------------------------

export const FIELD_KINDS = Object.freeze(['chat', 'email', 'password', 'name', 'search']);

// Each filter is tested against ONE character (a code point), never a whole string.
const NO_CONTROL = /^[^\u0000-\u001F\u007F-\u009F]$/u;
const EMAIL_CHAR = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~@-]$/;
const NAME_CHAR = /^[A-Za-z0-9_]$/;

/**
 * Typing defaults of a field kind: `{ maxLength, layout, filter, masked, multiline }`.
 * `layout` is the keyboard page that opens first; `locale` ('ru' | 'en') only matters for free-text kinds.
 */
export function fieldDefaults(kind, { locale = 'en' } = {}) {
    const text = locale === 'ru' ? 'ru' : 'en';
    switch (kind) {
        case 'chat':
            return { maxLength: 200, layout: text, filter: NO_CONTROL, masked: false, multiline: false };
        case 'email':
            return { maxLength: 254, layout: 'en', filter: EMAIL_CHAR, masked: false, multiline: false };
        case 'password':
            return { maxLength: 128, layout: 'en', filter: NO_CONTROL, masked: true, multiline: false };
        case 'name':
            return { maxLength: 16, layout: 'en', filter: NAME_CHAR, masked: false, multiline: false };
        case 'search':
            return { maxLength: 40, layout: text, filter: NO_CONTROL, masked: false, multiline: false };
        default:
            throw new Error(`unknown field kind: ${kind}`);
    }
}
