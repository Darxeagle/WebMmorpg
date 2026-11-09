// The DrawList: the ONLY thing game code hands to the renderer each frame (plain data, no Pixi). Items inside every array are already in
// the order they must be painted (D12): the renderer never sorts. Game code should reuse its item objects between frames (pool them) so a
// frame allocates nothing; `resetDrawList` just empties the arrays.
//
// Passes, painted in this order over the ground: markers, shadows, bodies, flashes, then plates (screen space, UI px).
// All positions are WORLD px (feet for bodies/shadows/plates) unless stated; sizes of markers/shadows are world px.

/** Marker kinds. Within a frame markers are painted by kind (DISC, then RING, then ARC), inside a kind in list order. */
export const Marker = Object.freeze({ DISC: 0, RING: 1, ARC: 2 });

/**
 * @typedef {object} DrawCamera
 * @property {number} x world x of the view centre (the focus)
 * @property {number} y
 * @property {number} zoom the user zoom (CSS px per UI px = zoom * uiScale per world px)
 * @property {number} uiScale CSS px per UI px (worldSpace.uiScaleFor)
 *
 * @typedef {object} MarkerItem a flat shape on the ground (AoE fill, selection ring, cast progress arc)
 * @property {number} kind Marker.DISC | Marker.RING | Marker.ARC
 * @property {number} x
 * @property {number} y
 * @property {number} radius world px
 * @property {number} [width] stroke width, world px (RING, ARC); drawn at least 2 screen px wide
 * @property {number} color 0xRRGGBB
 * @property {number} [alpha] 0..1, default 1
 * @property {number} [progress] ARC only: 0..1 of the circle, clockwise from 12 o'clock
 *
 * @typedef {object} ShadowItem a blob shadow
 * @property {number} x
 * @property {number} y
 * @property {number} r world px radius
 * @property {number} [alpha] default 1 (the texture already carries the 0.35 peak)
 *
 * @typedef {object} BodyItem a sprite standing on (x, y)
 * @property {string} frame a registered frame id (renderer.registerTexture / registerSheet); unknown ids draw a placeholder disc
 * @property {number} x feet, world px
 * @property {number} y
 * @property {number} [scale] world px per texel, default 1
 * @property {boolean} [flip] mirror around the pivot
 * @property {number} [tint] 0xRRGGBB multiplier, default 0xffffff (also the colour of the placeholder disc)
 * @property {number} [alpha] default 1
 *
 * @typedef {object} FlashItem an additive impact flash
 * @property {number} x
 * @property {number} y
 * @property {number} radius world px
 * @property {number} color 0xRRGGBB
 * @property {number} [alpha]
 *
 * @typedef {object} PlateItem name text + bars, positioned from a world point; every size is in GUI px (the gui's scale: the 1080 x 1920 frame fitted into the window)
 * @property {number} x world x of the anchor (usually the feet)
 * @property {number} y
 * @property {number} [dyBody] distance up to the head in WORLD UI px (scaled with the body, default 0), added before dy
 * @property {number} dy GUI px added to the anchor's screen y (negative = up); the bars' top edge sits there, the text above it
 * @property {number} [ox] GUI px added to the anchor's screen x (default 0)
 * @property {string} [text] cached as a texture by text + style
 * @property {{size?: number, color?: number, bold?: boolean, stroke?: number}} [style] size in UI px (default 12), text colour, outline colour
 * @property {number} [hp] 0..1, negative or absent = no bars
 * @property {number} [mp] 0..1, negative or absent = no mana bar
 * @property {number} [barW] UI px, default 40
 * @property {number} [barH] UI px, default 4
 * @property {number} [hpColor] default 0x3fbf3f
 * @property {number} [mpColor] default 0x3f7fdf
 * @property {number} [alpha] default 1
 *
 * @typedef {object} DrawList
 * @property {DrawCamera} camera
 * @property {MarkerItem[]} markers
 * @property {ShadowItem[]} shadows
 * @property {BodyItem[]} bodies sorted by feet y ascending
 * @property {FlashItem[]} flashes
 * @property {PlateItem[]} plates sorted by screen y
 */

/** @returns {DrawList} */
export function createDrawList() {
    return { camera: { x: 0, y: 0, zoom: 1, uiScale: 1 }, markers: [], shadows: [], bodies: [], flashes: [], plates: [] };
}

/** Empties every pass (keeps the camera). */
export function resetDrawList(dl) {
    dl.markers.length = 0;
    dl.shadows.length = 0;
    dl.bodies.length = 0;
    dl.flashes.length = 0;
    dl.plates.length = 0;
    return dl;
}
