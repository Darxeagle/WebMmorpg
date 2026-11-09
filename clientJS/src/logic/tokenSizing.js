// Sizing of a token's composite quad (sprite + tinted halo), its flat selection ring and its blob shadow. Port of
// token_sizing.gd. Pure numbers in server px. Vector2 is `{ x, y }`, Rect2 is `{ x, y, w, h }`.
//
// Halo rule: the art pipeline authors each blob at whatever size its own silhouette-dilation+trim happens to produce:
// usually a bit bigger than the sprite, but for wide / flat silhouettes it can come out *smaller* on one or both axes,
// and then the halo no longer surrounds the sprite. The draw size is therefore the larger, per axis, of the halo's own
// native size and the sprite grown by `padding` px on every side. The quad IS that halo rect, centred on the sprite;
// without a halo it is the sprite rect plus the same padding.
//
// Every rect here is foot-relative with y UP (x right): the sprite's bottom edge is the foot line, so a 30x72 sprite is
// { x: -15, y: 0, w: 30, h: 72 } and anything below the feet has a negative y.

/** Px each halo pokes out beyond the sprite it wraps, per side. */
export const HALO_PADDING_PX = 4;
/** Room around a fallback disc inside its quad, for the stroke and the antialiased edge. */
export const DISC_PAD_PX = 2;

/** Selection ring radius from the sprite width (a ground circle a bit wider than the feet stance). */
export const RING_WIDTH_FACTOR = 0.45;
export const RING_MIN_PX = 12;
export const RING_MAX_PX = 44;
/** A fallback disc's ring sits this far outside the disc. */
export const DISC_RING_GAP_PX = 3;

/** Blob shadow radius from the body width (just inside the selection ring). */
export const SHADOW_WIDTH_FACTOR = 0.4;
export const SHADOW_MIN_PX = 8;
export const SHADOW_MAX_PX = 36;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * halo: native size `{x, y}` of the blob image. reference: the layer it should surround (null / zero = unknown, draw at
 * native size). Returns the size `{x, y}` to draw the halo at (the halo object itself when it has no size yet).
 */
export function computeHaloDrawSize(halo, reference, padding = HALO_PADDING_PX) {
    if (!halo || halo.x <= 0 || halo.y <= 0) return halo;
    if (!reference || reference.x <= 0 || reference.y <= 0) return { x: halo.x, y: halo.y };
    return { x: Math.max(halo.x, reference.x + padding * 2), y: Math.max(halo.y, reference.y + padding * 2) };
}

/**
 * Size of the composite quad for a sprite of `sprite` px and a halo of native `halo` px (null / zero = no halo): the
 * halo's draw size, or the sprite plus `padding` per side when there is no halo. Zero when there is no sprite.
 */
export function quadSize(sprite, halo, padding = HALO_PADDING_PX) {
    if (!sprite || sprite.x <= 0 || sprite.y <= 0) return { x: 0, y: 0 };
    if (!halo || halo.x <= 0 || halo.y <= 0) return { x: sprite.x + padding * 2, y: sprite.y + padding * 2 };
    return computeHaloDrawSize(halo, sprite, padding);
}

/** How far (px) the quad reaches below the feet: it is centred on the sprite, whose bottom edge is the foot line. */
export function belowFeet(sprite, quad) {
    return (quad.y - sprite.y) * 0.5;
}

/** The sprite's own rect (foot-relative, y up): bottom-centre on the feet. This is also what picking uses. */
export function spriteRect(sprite) {
    return { x: -sprite.x * 0.5, y: 0, w: sprite.x, h: sprite.y };
}

/** The quad's rect (foot-relative, y up): centred on the sprite, so it starts belowFeet() under the foot line. */
export function quadRect(sprite, quad) {
    return { x: -quad.x * 0.5, y: -belowFeet(sprite, quad), w: quad.x, h: quad.y };
}

/**
 * Where the sprite sits inside the quad, in the quad's UV space ((0,0) = top-left of the picture): centred, as a rect
 * `{x, y, w, h}`. The whole quad when the sizes are unknown.
 */
export function spriteUvRect(sprite, quad) {
    if (quad.x <= 0 || quad.y <= 0 || sprite.x <= 0 || sprite.y <= 0) return { x: 0, y: 0, w: 1, h: 1 };
    const w = sprite.x / quad.x;
    const h = sprite.y / quad.y;
    return { x: (1 - w) * 0.5, y: (1 - h) * 0.5, w, h };
}

/** Selection ring radius (px) under a sprite `spriteWidth` px wide. */
export function ringRadius(spriteWidth) {
    return clamp(spriteWidth * RING_WIDTH_FACTOR, RING_MIN_PX, RING_MAX_PX);
}

/** Selection ring radius (px) around a fallback disc of `radius` px. */
export function discRingRadius(radius) {
    return radius + DISC_RING_GAP_PX;
}

/** Blob shadow radius (px) under a body `width` px wide (a sprite's width, or a disc's diameter). */
export function shadowRadius(width) {
    return clamp(width * SHADOW_WIDTH_FACTOR, SHADOW_MIN_PX, SHADOW_MAX_PX);
}

/**
 * Blob shadow radius (px) under a figure whose selection ring has radius `footprint` (an animated sprite set states the
 * ring directly): the shadow of the sprite width that ring would belong to.
 */
export function footprintShadowRadius(footprint) {
    return shadowRadius(footprint / RING_WIDTH_FACTOR);
}

/**
 * Where `inner` (a foot-relative rect, y up) sits inside `quad` (the same), in the quad's UV space ((0,0) = the quad's
 * top-left). For a centred sprite in a centred quad this is spriteUvRect; it also answers for a quad that reaches
 * further below the feet than above.
 */
export function uvOf(inner, quad) {
    if (quad.w <= 0 || quad.h <= 0) return { x: 0, y: 0, w: 1, h: 1 };
    return {
        x: (inner.x - quad.x) / quad.w,
        y: (quad.y + quad.h - (inner.y + inner.h)) / quad.h,
        w: inner.w / quad.w,
        h: inner.h / quad.h,
    };
}

/**
 * `quad` (foot-relative rect, y up, symmetric about the feet) grown so the ground shadow of a figure `sprite` (its rect)
 * fits: every point at height h lands `groundPerHeight * h` px from the feet (x right, y DOWN on the ground, so below
 * the feet line), plus `soft` px all round. The quad stays symmetric in x and only ever grows.
 */
export function growForShadow(quad, sprite, groundPerHeight, soft) {
    const h = Math.max(sprite.y + sprite.h, 0);
    const left = Math.min(quad.x, sprite.x + Math.min(groundPerHeight.x * h, 0) - soft);
    const right = Math.max(quad.x + quad.w, sprite.x + sprite.w + Math.max(groundPerHeight.x * h, 0) + soft);
    const half = Math.max(Math.abs(left), Math.abs(right));
    const bottom = Math.min(quad.y, -(Math.max(groundPerHeight.y, 0) * h + soft));
    return { x: -half, y: bottom, w: 2 * half, h: quad.y + quad.h - bottom };
}
