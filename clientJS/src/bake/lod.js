// LOD choice and tile selection (port of MapBake.choose_lod / tiles_in_view / tile_at, with D10's slack).

/** A LOD is chosen if its px per unit times this covers what the screen needs (0.25 = 25 % softness tolerated), D10. */
export const LOD_SLACK = 1.25;
/** Extra hysteresis around a switch so a zoom resting on a threshold does not flicker. */
export const LOD_HYSTERESIS = 1.1;
/** The view is padded by this many world units when tiles are requested, so a tile is there before the camera needs it. */
export const VIEW_MARGIN_UNITS = 200;

/**
 * The LOD index to show for a screen needing `need` physical px per world unit: the COARSEST LOD with `pxPerUnit * slack >= need` (the
 * cheapest acceptably sharp one), the finest when none does. `current` (-1 = none) is kept inside a small band around a switch.
 * @param {{pxPerUnit: number}[]} lods finest first
 */
export function chooseLod(lods, need, current = -1, slack = LOD_SLACK) {
    let ideal = 0;
    for (let i = lods.length - 1; i >= 0; i--) {
        if (lods[i].pxPerUnit * slack >= need) { ideal = i; break; }
    }
    if (current < 0 || current >= lods.length || current === ideal) return ideal;
    if (current > ideal) {
        // Coarser than ideal: tolerate a little more blur before leaving it.
        return need <= lods[current].pxPerUnit * slack * LOD_HYSTERESIS ? current : ideal;
    }
    // Finer than ideal: keep it until the coarser one clearly suffices.
    return need >= (lods[ideal].pxPerUnit * slack) / LOD_HYSTERESIS ? current : ideal;
}

/**
 * Tile indices (row * cols + col) of `lod` touched by `view` {x,y,w,h} padded by `margin`, clipped to the lattice, row-major. Pushed into
 * `out` (cleared first) so a frame allocates nothing.
 */
export function tilesInView(lod, view, margin = VIEW_MARGIN_UNITS, out = []) {
    out.length = 0;
    const tw = lod.tileWorld;
    const c0 = Math.max(0, Math.floor((view.x - margin - lod.x) / tw));
    const c1 = Math.min(lod.cols - 1, Math.floor((view.x + view.w + margin - lod.x) / tw));
    const r0 = Math.max(0, Math.floor((view.y - margin - lod.y) / tw));
    const r1 = Math.min(lod.rows - 1, Math.floor((view.y + view.h + margin - lod.y) / tw));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(r * lod.cols + c);
    return out;
}

/** How many tiles `tilesInView` would return, without building the list. */
export function countTilesInView(lod, view, margin = VIEW_MARGIN_UNITS) {
    const tw = lod.tileWorld;
    const c0 = Math.max(0, Math.floor((view.x - margin - lod.x) / tw));
    const c1 = Math.min(lod.cols - 1, Math.floor((view.x + view.w + margin - lod.x) / tw));
    const r0 = Math.max(0, Math.floor((view.y - margin - lod.y) / tw));
    const r1 = Math.min(lod.rows - 1, Math.floor((view.y + view.h + margin - lod.y) / tw));
    return Math.max(0, c1 - c0 + 1) * Math.max(0, r1 - r0 + 1);
}

/** The tile index of `lod` containing world point (x, y), or -1 outside the lattice. */
export function tileAt(lod, x, y) {
    if (x < lod.x || y < lod.y || x >= lod.x + lod.w || y >= lod.y + lod.h) return -1;
    const c = Math.min(lod.cols - 1, Math.floor((x - lod.x) / lod.tileWorld));
    const r = Math.min(lod.rows - 1, Math.floor((y - lod.y) / lod.tileWorld));
    return r * lod.cols + c;
}

/** How many RGBA8 tiles of `tilePx` a byte budget holds. */
export function tilesThatFit(budgetBytes, tilePx = 512) {
    return Math.max(1, Math.floor(budgetBytes / (tilePx * tilePx * 4)));
}
