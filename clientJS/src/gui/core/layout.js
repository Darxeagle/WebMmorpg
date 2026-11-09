// Pure layout math for the gui (no widgets, no Pixi): anchors and row / column flow. Everything is in UI px.
//
// Anchors  { h: 'left'|'center'|'right'|'stretch', v: 'top'|'center'|'bottom'|'stretch', dx, dy, ml, mr, mt, mb, to: 'parent'|'safe' }
//   h/v pick the edge or centre of the reference rect (the parent, or the safe-area rect); dx / dy push the widget INWARD from that edge
//   (centre: a plain offset, +x right, +y down); 'stretch' fills the rect minus the margins ml/mr (h) or mt/mb (v). Strings are shorthand:
//   'top-left' 'top' 'top-right' 'left' 'center' 'right' 'bottom-left' 'bottom' 'bottom-right' 'fill'.
// Flow     rows and columns with gap, padding, cross-axis align, main-axis justify and wrapping (the hotbar is a wrapping centred row).

const SHORT = {
    'top-left': ['left', 'top'], top: ['center', 'top'], 'top-right': ['right', 'top'],
    left: ['left', 'center'], center: ['center', 'center'], right: ['right', 'center'],
    'bottom-left': ['left', 'bottom'], bottom: ['center', 'bottom'], 'bottom-right': ['right', 'bottom'],
    fill: ['stretch', 'stretch'],
};

/** Normalises an anchor spec (a shorthand string or an object) into a full anchor object; `extra` merges offsets: ('top-right', {dx: 8, dy: 8}). */
export function makeAnchor(spec, extra) {
    let h;
    let v;
    let src = {};
    if (typeof spec === 'string') {
        const s = SHORT[spec];
        if (!s) throw new Error(`unknown anchor '${spec}'`);
        [h, v] = s;
    } else {
        src = spec || {};
        h = src.h || 'left';
        v = src.v || 'top';
    }
    const e = extra || {};
    const pick = (k) => e[k] ?? src[k] ?? 0;
    return { h, v, to: (e.to ?? src.to) === 'safe' ? 'safe' : 'parent', dx: pick('dx'), dy: pick('dy'), ml: pick('ml'), mr: pick('mr'), mt: pick('mt'), mb: pick('mb') };
}

/**
 * Resolves an anchor for a widget of size (w, h) against the reference rect `ref` {x, y, w, h}; writes {x, y, w, h} into `out` (and returns it).
 * With 'stretch' the size comes from the rect, otherwise it stays (w, h).
 */
export function resolveAnchor(a, w, h, ref, out) {
    let x;
    let ow = w;
    if (a.h === 'right') x = ref.x + ref.w - w - a.dx;
    else if (a.h === 'center') x = ref.x + (ref.w - w) / 2 + a.dx;
    else if (a.h === 'stretch') { x = ref.x + a.ml; ow = Math.max(0, ref.w - a.ml - a.mr); } else x = ref.x + a.dx;
    let y;
    let oh = h;
    if (a.v === 'bottom') y = ref.y + ref.h - h - a.dy;
    else if (a.v === 'center') y = ref.y + (ref.h - h) / 2 + a.dy;
    else if (a.v === 'stretch') { y = ref.y + a.mt; oh = Math.max(0, ref.h - a.mt - a.mb); } else y = ref.y + a.dy;
    out.x = x;
    out.y = y;
    out.w = ow;
    out.h = oh;
    return out;
}

/** The safe-area rect {x, y, w, h} of a gui size ({uiW, uiH, safe: {l, t, r, b}}), written into `out`. */
export function safeRect(size, out) {
    const s = size.safe;
    out.x = s.l;
    out.y = s.t;
    out.w = Math.max(0, size.uiW - s.l - s.r);
    out.h = Math.max(0, size.uiH - s.t - s.b);
    return out;
}

/** {l, t, r, b} from a number or a partial object. */
export function normPadding(p, out = { l: 0, t: 0, r: 0, b: 0 }) {
    if (typeof p === 'number') { out.l = out.t = out.r = out.b = p; return out; }
    out.l = (p && p.l) || 0;
    out.t = (p && p.t) || 0;
    out.r = (p && p.r) || 0;
    out.b = (p && p.b) || 0;
    return out;
}

function place(item, x, y, w, h) {
    if (item.place) { item.place(x, y, w, h); return; }
    item.x = x;
    item.y = y;
    item.w = w;
    item.h = h;
}

const lineScratch = { start: 0, end: 0, main: 0, cross: 0 };

/**
 * Lays `items` ({w, h} + optional place(x, y, w, h); plain objects get x / y / w / h assigned) out in a row or a column and writes the content
 * size (padding included) into `out` {w, h}.
 * @param {object[]} items  only the ones that take part (the caller drops invisible widgets)
 * @param {{dir?: 'row'|'column', gap?: number, crossGap?: number, padding?: number|object, align?: 'start'|'center'|'end'|'stretch',
 *          justify?: 'start'|'center'|'end'|'space-between', wrap?: boolean, limit?: number, mainSize?: number, crossSize?: number}} o
 *   gap          space between neighbours along the main axis; crossGap between wrapped lines (default = gap)
 *   limit        wrapping: the main-axis space available INSIDE the padding (a line breaks before an item that would not fit)
 *   mainSize     the container's main size (padding included) used by `justify`; without it the content size is used (justify has no effect)
 *   crossSize    the container's cross size (padding included) used by align centre / end / stretch; without it the tallest line is used
 */
export function flowLayout(items, o, out) {
    const row = (o.dir || 'row') === 'row';
    const gap = o.gap || 0;
    const crossGap = o.crossGap === undefined ? gap : o.crossGap;
    const pad = normPadding(o.padding);
    const padMain0 = row ? pad.l : pad.t;
    const padMain1 = row ? pad.r : pad.b;
    const padCross0 = row ? pad.t : pad.l;
    const padCross1 = row ? pad.b : pad.r;
    const align = o.align || 'start';
    const justify = o.justify || 'start';
    const limit = o.wrap && o.limit > 0 ? o.limit : Infinity;
    const innerMain = o.mainSize !== undefined ? Math.max(0, o.mainSize - padMain0 - padMain1) : -1;

    // Pass 1: cut the items into lines.
    const n = items.length;
    let maxMain = 0;
    let crossTotal = 0;
    let lineCount = 0;
    // First, measure the lines (start index, end index, main length, cross size); second, place. Two passes avoid allocating a lines array:
    // the second pass recomputes the same breaks.
    let i = 0;
    while (i < n) {
        const ln = measureLine(items, i, row, gap, limit, lineScratch);
        maxMain = Math.max(maxMain, ln.main);
        crossTotal += ln.cross + (lineCount > 0 ? crossGap : 0);
        lineCount++;
        i = ln.end;
    }
    const contentMain = maxMain;
    const crossInner = o.crossSize !== undefined ? Math.max(0, o.crossSize - padCross0 - padCross1) : crossTotal;
    const mainInner = innerMain >= 0 ? innerMain : contentMain;

    // Pass 2: place.
    let cross = padCross0;
    i = 0;
    let first = true;
    // Single line + explicit cross size: align inside the whole cross size; wrapped lines stack from the start.
    const single = lineCount <= 1;
    while (i < n) {
        const ln = measureLine(items, i, row, gap, limit, lineScratch);
        const count = ln.end - ln.start;
        if (!first) cross += crossGap;
        first = false;
        const lineCross = single && o.crossSize !== undefined ? crossInner : ln.cross;
        let main = padMain0;
        let spacing = gap;
        if (justify === 'center') main += (mainInner - ln.main) / 2;
        else if (justify === 'end') main += mainInner - ln.main;
        else if (justify === 'space-between' && count > 1) spacing = gap + (mainInner - ln.main) / (count - 1);
        for (let k = ln.start; k < ln.end; k++) {
            const it = items[k];
            const im = row ? it.w : it.h;
            const ic = row ? it.h : it.w;
            let c = cross;
            let size = ic;
            if (align === 'center') c += (lineCross - ic) / 2;
            else if (align === 'end') c += lineCross - ic;
            else if (align === 'stretch') size = lineCross;
            if (row) place(it, main, c, im, size); else place(it, c, main, size, im);
            main += im + spacing;
        }
        cross += lineCross;
        i = ln.end;
    }
    const totalMain = padMain0 + contentMain + padMain1;
    const totalCross = padCross0 + (o.crossSize !== undefined && single ? crossInner : crossTotal) + padCross1;
    out.w = row ? totalMain : totalCross;
    out.h = row ? totalCross : totalMain;
    return out;
}

function measureLine(items, start, row, gap, limit, ln) {
    let main = 0;
    let cross = 0;
    let end = start;
    while (end < items.length) {
        const it = items[end];
        const im = row ? it.w : it.h;
        const ic = row ? it.h : it.w;
        const next = end === start ? im : main + gap + im;
        if (end > start && next > limit) break;
        main = next;
        if (ic > cross) cross = ic;
        end++;
    }
    ln.start = start;
    ln.end = end;
    ln.main = main;
    ln.cross = cross;
    return ln;
}

/** Clamps a rect of size (w, h) at (x, y) into `bounds` {x, y, w, h} (it is pinned to the top-left when it is bigger); writes {x, y} into `out`. */
export function clampInto(x, y, w, h, bounds, out) {
    out.x = Math.max(bounds.x, Math.min(x, bounds.x + bounds.w - w));
    out.y = Math.max(bounds.y, Math.min(y, bounds.y + bounds.h - h));
    return out;
}
