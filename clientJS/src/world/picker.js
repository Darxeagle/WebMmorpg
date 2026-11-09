// Picking: what is under a screen point. Pure CPU geometry on the views' last-frame positions (no ray casting: the camera is strictly top
// down, every sprite is a screen-parallel card). Port of clientGodot/src/world/world_picker.gd with the D14 floor.
//
// Rules (exact):
//   - candidates are NPCs, other players, loot and resource nodes; the local player and shots are never pickable;
//   - a pick rect (foot-relative, y up) is grown by PICK_PAD_UI px (UI px) on every side, then widened/raised around its centre to at least
//     PICK_MIN_UI px (UI px) square and never below PICK_MIN_CSS px (D14: a 32 UI px target is ~22 CSS px on a phone, finger-hostile);
//   - the winner is the sprite with the LARGEST feet y (drawn on top); a tie (<= TIE_EPS) goes to the kind order NPC > player > item > node.
// The ground point is the inverse of the world transform.

export const PICK_PAD_UI = 10;
export const PICK_MIN_UI = 32;
export const PICK_MIN_CSS = 36;
export const TIE_EPS = 1e-3;
export const KIND_PRIORITY = Object.freeze(['npc', 'player', 'item', 'node']);

/**
 * Whether the screen point (sx, sy) (CSS px) is inside the padded pick rect of a thing standing on (x, y).
 * `view` = a WorldView (focus, s, uiScale, size); the rect is foot-relative: x from `rx` to `rx + rw`, y from 0 up to `rh`.
 */
export function hitsRect(view, x, y, rx, rw, rh, sx, sy) {
    const s = view.s;
    const fx = (x - view.focusX) * s + view.width * 0.5;
    const fy = (y - view.focusY) * s + view.height * 0.5;
    const pad = PICK_PAD_UI * view.uiScale;
    const minSize = Math.max(PICK_MIN_UI * view.uiScale, PICK_MIN_CSS);
    let left = fx + rx * s - pad;
    let right = fx + (rx + rw) * s + pad;
    let top = fy - rh * s - pad;
    let bottom = fy + pad;
    if (right - left < minSize) {
        const grow = (minSize - (right - left)) * 0.5;
        left -= grow;
        right += grow;
    }
    if (bottom - top < minSize) {
        const grow = (minSize - (bottom - top)) * 0.5;
        top -= grow;
        bottom += grow;
    }
    return sx >= left && sx <= right && sy >= top && sy <= bottom;
}

/**
 * Picks the entity under (sx, sy). `lists` = arrays of pickable views in KIND_PRIORITY order (npc, player, item, node); a view needs
 * `kind, id, x, y, pickX, pickW, pickH` and is skipped when `view.pickable === false`. Writes the result into `out` ({kind, id}; kind '' = none)
 * and returns it.
 */
export function pickEntity(view, lists, sx, sy, out) {
    out.kind = '';
    out.id = null;
    let bestKey = Infinity;
    let bestRank = KIND_PRIORITY.length;
    for (let rank = 0; rank < lists.length; rank++) {
        const list = lists[rank];
        for (let i = 0; i < list.length; i++) {
            const v = list[i];
            if (v.pickable === false) continue;
            if (!hitsRect(view, v.x, v.y, v.pickX, v.pickW, v.pickH, sx, sy)) continue;
            const key = -v.y;
            if (key < bestKey - TIE_EPS || (Math.abs(key - bestKey) <= TIE_EPS && rank < bestRank)) {
                bestKey = key;
                bestRank = rank;
                out.kind = v.kind;
                out.id = v.id;
            }
        }
    }
    return out;
}
