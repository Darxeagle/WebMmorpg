// Pure text layout for the gui's cached text textures (no canvas, no Pixi): greedy word wrap with an optional line cap and an ellipsis.
// `measure(str)` returns the width of a string in the unit of `maxWidth`. Words are split into code points, so emoji / surrogate pairs
// never break in the middle.

export const ELLIPSIS = '…';

/** `str` + ellipsis, shortened (by code points) until it fits `maxWidth`. */
export function withEllipsis(str, maxWidth, measure) {
    const chars = Array.from(str);
    let lo = 0;
    let hi = chars.length;
    // Largest n whose prefix + ellipsis fits (the width grows with n).
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (measure(chars.slice(0, mid).join('').trimEnd() + ELLIPSIS) <= maxWidth) lo = mid; else hi = mid - 1;
    }
    return chars.slice(0, lo).join('').trimEnd() + ELLIPSIS;
}

/** `str` itself when it fits `maxWidth`, else shortened with an ellipsis. */
export function ellipsize(str, maxWidth, measure) {
    return measure(str) <= maxWidth ? str : withEllipsis(str, maxWidth, measure);
}

/** The greedy layout both wrappers share: lines no wider than `maxWidth` unless a word is (`breakWords` false) wider than the line itself. */
function layout(text, maxWidth, measure, breakWords) {
    const out = [];
    for (const para of String(text).split('\n')) {
        if (maxWidth <= 0) { out.push(para); continue; }
        let line = '';
        for (const word of para.split(' ')) {
            const probe = line === '' ? word : `${line} ${word}`;
            if (measure(probe) <= maxWidth) { line = probe; continue; }
            if (line !== '') { out.push(line); line = ''; }
            if (measure(word) <= maxWidth || !breakWords) { line = word; continue; }
            // A word wider than the whole line: fill lines character by character.
            let piece = '';
            for (const ch of Array.from(word)) {
                if (piece !== '' && measure(piece + ch) > maxWidth) { out.push(piece); piece = ''; }
                piece += ch;
            }
            line = piece;
        }
        out.push(line);
    }
    return out;
}

/**
 * Breaks `text` into lines no wider than `maxWidth` (0 = no limit: only explicit newlines break). `maxLines` (0 = unlimited) caps the line
 * count: when text was cut, the last kept line ends with an ellipsis. A single word wider than the limit is split by characters; a line
 * that is still too wide at the end (a lone wide glyph) is ellipsized.
 * `breakWords = false` keeps every word whole: a word wider than the limit sits on a line of its own and that line is ellipsized (a word
 * is never cut in the middle without a mark).
 * @returns {string[]} at least one line (possibly '')
 */
export function wrapText(text, maxWidth, maxLines, measure, breakWords = true) {
    const out = layout(text, maxWidth, measure, breakWords);
    if (maxLines > 0 && out.length > maxLines) {
        out.length = maxLines;
        out[maxLines - 1] = maxWidth > 0 ? withEllipsis(out[maxLines - 1], maxWidth, measure) : out[maxLines - 1] + ELLIPSIS;
    }
    if (maxWidth > 0) {
        // Whole words: every over-wide line is a lone long word. Otherwise only the last line can still be too wide (a lone wide glyph).
        for (let i = breakWords ? out.length - 1 : 0; i < out.length; i++) out[i] = ellipsize(out[i], maxWidth, measure);
    }
    return out;
}

/** Whether `text` fits a `maxWidth` x `maxLines` box with every word whole and nothing cut (`maxLines` 0 = any number of lines). */
export function fitsWholeWords(text, maxWidth, maxLines, measure) {
    const lines = layout(text, maxWidth, measure, false);
    if (maxLines > 0 && lines.length > maxLines) return false;
    return lines.every((line) => measure(line) <= maxWidth);
}

/**
 * The largest font size from `size` down to `minSize` (in steps of `step`) at which `text` fits the box with whole words (fitsWholeWords), or
 * `minSize` when none does (the caller then ellipsizes). `measureAt(s)` returns the `measure` function of font size `s`.
 */
export function fitSize(text, maxWidth, maxLines, size, minSize, measureAt, step = 0.5) {
    if (!(maxWidth > 0) || !(minSize < size)) return size;
    const steps = Math.floor((size - minSize) / step);
    for (let k = 0; k <= steps; k++) {
        const s = size - k * step;
        if (fitsWholeWords(text, maxWidth, maxLines, measureAt(s))) return s;
    }
    return minSize;
}
