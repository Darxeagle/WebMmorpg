class_name TokenSizing
extends RefCounted
## Sizing of a token's composite billboard quad (sprite + tinted halo), its flat selection ring and its blob shadow.
## Pure numbers in server px; BillboardBody turns them into shader uniforms, TokenView into ring/shadow radii.
##
## Halo rule: the art pipeline authors each blob at whatever size its own silhouette-dilation+trim happens to produce
## (art/scripts/make_outline_sprites.py): usually a bit bigger than the sprite, but for wide/flat silhouettes it can come
## out *smaller* on one or both axes, and then the halo no longer surrounds the sprite. The draw size is therefore the
## larger, per axis, of the halo's own native size and the sprite grown by `padding` px on every side. The quad IS that
## halo rect, centred on the sprite (as the 2D layers were); without a halo it is the sprite rect plus the same padding.
##
## Every rect here is foot-relative with y UP (x right): the sprite's bottom edge is the foot line, so a 30x72 sprite is
## Rect2(-15, 0, 30, 72) and anything below the feet has a negative y.

## Px each halo pokes out beyond the sprite it wraps, per side.
const HALO_PADDING_PX := 4.0
## Room around a fallback disc (a "sprite" of its diameter, standing on its feet) inside its quad, for the stroke and the
## antialiased edge.
const DISC_PAD_PX := 2.0

## Selection ring radius from the sprite width (a ground circle a bit wider than the feet stance).
const RING_WIDTH_FACTOR := 0.45
const RING_MIN_PX := 12.0
const RING_MAX_PX := 44.0
## A fallback disc's ring sits this far outside the disc.
const DISC_RING_GAP_PX := 3.0

## Blob shadow radius from the body width (just inside the selection ring).
const SHADOW_WIDTH_FACTOR := 0.4
const SHADOW_MIN_PX := 8.0
const SHADOW_MAX_PX := 36.0


## halo: native size of the blob image. reference: the layer it should surround (Vector2.ZERO = unknown, draw at native
## size). Returns the size to draw the halo at.
static func compute_halo_draw_size(halo: Vector2, reference: Vector2, padding: float = HALO_PADDING_PX) -> Vector2:
	if halo.x <= 0.0 or halo.y <= 0.0:
		return halo
	if reference.x <= 0.0 or reference.y <= 0.0:
		return halo
	return Vector2(maxf(halo.x, reference.x + padding * 2.0), maxf(halo.y, reference.y + padding * 2.0))


## Size (px) of the composite quad for a sprite of `sprite` px and a halo of native `halo` px (Vector2.ZERO = no halo):
## the halo's draw size, or the sprite plus `padding` per side when there is no halo. ZERO when there is no sprite.
static func quad_size(sprite: Vector2, halo: Vector2, padding: float = HALO_PADDING_PX) -> Vector2:
	if sprite.x <= 0.0 or sprite.y <= 0.0:
		return Vector2.ZERO
	if halo.x <= 0.0 or halo.y <= 0.0:
		return sprite + Vector2(padding, padding) * 2.0
	return compute_halo_draw_size(halo, sprite, padding)


## How far (px) the quad reaches below the feet: it is centred on the sprite, whose bottom edge is the foot line.
static func below_feet(sprite: Vector2, quad: Vector2) -> float:
	return (quad.y - sprite.y) * 0.5


## The sprite's own rect (foot-relative, y up): bottom-centre on the feet. This is also what picking uses.
static func sprite_rect(sprite: Vector2) -> Rect2:
	return Rect2(-sprite.x * 0.5, 0.0, sprite.x, sprite.y)


## The quad's rect (foot-relative, y up): centred on the sprite, so it starts below_feet() under the foot line.
static func quad_rect(sprite: Vector2, quad: Vector2) -> Rect2:
	return Rect2(-quad.x * 0.5, -below_feet(sprite, quad), quad.x, quad.y)


## Where the sprite sits inside the quad, in the quad's UV space ((0,0) = top-left of the picture): centred, as a
## Rect2(top-left, size). The whole quad when the sizes are unknown.
static func sprite_uv_rect(sprite: Vector2, quad: Vector2) -> Rect2:
	if quad.x <= 0.0 or quad.y <= 0.0 or sprite.x <= 0.0 or sprite.y <= 0.0:
		return Rect2(0.0, 0.0, 1.0, 1.0)
	var size := sprite / quad
	return Rect2((Vector2.ONE - size) * 0.5, size)


## Selection ring radius (px) under a sprite `sprite_width` px wide.
static func ring_radius(sprite_width: float) -> float:
	return clampf(sprite_width * RING_WIDTH_FACTOR, RING_MIN_PX, RING_MAX_PX)


## Selection ring radius (px) around a fallback disc of `radius` px.
static func disc_ring_radius(radius: float) -> float:
	return radius + DISC_RING_GAP_PX


## Blob shadow radius (px) under a body `width` px wide (a sprite's width, or a disc's diameter).
static func shadow_radius(width: float) -> float:
	return clampf(width * SHADOW_WIDTH_FACTOR, SHADOW_MIN_PX, SHADOW_MAX_PX)


## Blob shadow radius (px) under a figure whose selection ring has radius `footprint` (an animated sprite set states the ring
## directly): the shadow of the sprite width that ring would belong to.
static func footprint_shadow_radius(footprint: float) -> float:
	return shadow_radius(footprint / RING_WIDTH_FACTOR)


## Where `inner` (a foot-relative rect, y up) sits inside `quad` (the same), in the quad's UV space ((0,0) = the quad's top-left): Rect2(top-left, size).
## For a centred sprite in a centred quad this is sprite_uv_rect; it also answers for a quad that reaches further below the feet than above.
static func uv_of(inner: Rect2, quad: Rect2) -> Rect2:
	if quad.size.x <= 0.0 or quad.size.y <= 0.0:
		return Rect2(0.0, 0.0, 1.0, 1.0)
	return Rect2((inner.position.x - quad.position.x) / quad.size.x, (quad.end.y - inner.end.y) / quad.size.y, inner.size.x / quad.size.x, inner.size.y / quad.size.y)


## `quad` (foot-relative rect, y up, symmetric about the feet) grown so the ground shadow of a figure `sprite` (its rect) fits: every point at height h
## lands `ground_per_height * h` px from the feet (x right, y DOWN on the ground, so below the feet line), plus `soft` px all round. The quad stays
## symmetric in x (the shader centres it on the feet) and only ever grows: its top and its existing margins are kept.
static func grow_for_shadow(quad: Rect2, sprite: Rect2, ground_per_height: Vector2, soft: float) -> Rect2:
	var h := maxf(sprite.end.y, 0.0)
	var left := minf(quad.position.x, sprite.position.x + minf(ground_per_height.x * h, 0.0) - soft)
	var right := maxf(quad.end.x, sprite.end.x + maxf(ground_per_height.x * h, 0.0) + soft)
	var half := maxf(absf(left), absf(right))
	var bottom := minf(quad.position.y, -(maxf(ground_per_height.y, 0.0) * h + soft))
	return Rect2(-half, bottom, 2.0 * half, quad.end.y - bottom)
