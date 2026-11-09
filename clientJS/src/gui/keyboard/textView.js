// Pure helpers for showing ONE line of editable text inside a box that may be narrower than the text (no Pixi, no canvas: the caller passes a
// `measure(str) -> width` function).
//
//   visibleWindow(chars, caret, maxW, measure, prevStart)   which slice of the text to draw so the caret is inside the box
//   indexAtX(chars, start, x, measure)                      the caret index nearest to a click at x (box space) when the slice starts at `start`
//
// `chars` is the display text as an array of code points (the caret is a code point index, see editing.js). The slice keeps the previous start
// while the caret stays inside it, so typing does not make the text jump around.

/**
 * @param {string[]} chars   the display text, one entry per code point
 * @param {number} caret     caret index 0..chars.length
 * @param {number} maxW      the box width
 * @param {(s: string) => number} measure
 * @param {number} [prevStart]
 * @returns {{start: number, end: number, text: string, caretX: number}}  text = chars[start..end); caretX = x of the caret inside the box
 */
export function visibleWindow(chars, caret, maxW, measure, prevStart = 0) {
    const n = chars.length;
    const c = Math.max(0, Math.min(caret, n));
    const slice = (a, b) => chars.slice(a, b).join('');
    let start = Math.max(0, Math.min(prevStart, c));
    if (n === 0) return { start: 0, end: 0, text: '', caretX: 0 };
    if (maxW <= 0) return { start: c, end: c, text: '', caretX: 0 };
    // The caret must fit: move the start right until [start, caret) fits. The width shrinks as start grows, so binary search.
    if (measure(slice(start, c)) > maxW) {
        let lo = start;
        let hi = c;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (measure(slice(mid, c)) <= maxW) hi = mid; else lo = mid + 1;
        }
        start = lo;
    }
    // Extend to the right as far as it fits (the box shows what follows the caret too).
    let lo = c;
    let hi = n;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (measure(slice(start, mid)) <= maxW) lo = mid; else hi = mid - 1;
    }
    const end = lo;
    // Everything to the right fits and there is room left over (text was deleted): pull the start back so the box is filled from the right.
    if (end === n && start > 0) {
        let a = 0;
        let b = start;
        while (a < b) {
            const mid = (a + b) >> 1;
            if (measure(slice(mid, n)) <= maxW) b = mid; else a = mid + 1;
        }
        start = a;
    }
    return { start, end, text: slice(start, end), caretX: measure(slice(start, c)) };
}

/** The caret index (start..chars.length) whose x is nearest to `x`, for a slice starting at `start`. */
export function indexAtX(chars, start, x, measure) {
    const n = chars.length;
    if (x <= 0) return Math.max(0, Math.min(start, n));
    const widthTo = (i) => measure(chars.slice(start, i).join(''));
    let lo = start;
    let hi = n;
    // Smallest i with widthTo(i) >= x.
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (widthTo(mid) >= x) hi = mid; else lo = mid + 1;
    }
    if (lo <= start) return start;
    const before = widthTo(lo - 1);
    const after = widthTo(lo);
    return x - before < after - x ? lo - 1 : lo;
}
