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

/**
 * Breaks `text` into lines no wider than `maxWidth` (0 = no limit: only explicit newlines break). `maxLines` (0 = unlimited) caps the line
 * count: when text was cut, the last kept line ends with an ellipsis. A single word wider than the limit is split by characters; a line
 * that is still too wide at the end (a lone wide glyph) is ellipsized.
 * @returns {string[]} at least one line (possibly '')
 */
export function wrapText(text, maxWidth, maxLines, measure) {
    const paragraphs = String(text).split('\n');
    const out = [];
    for (const para of paragraphs) {
        if (maxWidth <= 0) { out.push(para); continue; }
        let line = '';
        for (const word of para.split(' ')) {
            const probe = line === '' ? word : `${line} ${word}`;
            if (measure(probe) <= maxWidth) { line = probe; continue; }
            if (line !== '') { out.push(line); line = ''; }
            if (measure(word) <= maxWidth) { line = word; continue; }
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
    if (maxLines > 0 && out.length > maxLines) {
        out.length = maxLines;
        out[maxLines - 1] = maxWidth > 0 ? withEllipsis(out[maxLines - 1], maxWidth, measure) : out[maxLines - 1] + ELLIPSIS;
    } else if (maxWidth > 0) {
        const last = out.length - 1;
        out[last] = ellipsize(out[last], maxWidth, measure);
    }
    return out;
}
