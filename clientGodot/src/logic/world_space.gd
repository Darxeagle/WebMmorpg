class_name WorldSpace
extends RefCounted
## The ONE place that maps between the server's 2D world (px, +y toward the bottom of the screen) and the client's 3D
## scene (units). Nothing else builds a Vector3 from a world point or reads a Vector3 back as one: models, controllers and
## commands only ever see Vector2 px, and the picking/overlay code goes through the helpers below.
##
## Mapping: server (x, y) px  ->  scene (x, 0, y) * SCALE, height above the ground on +y. The camera hangs straight above
## looking down with screen-up toward -z, so server +x is screen-right and server +y is screen-down: the 2D layout, unmirrored.
##
## The camera is always the orthographic straight-down one (see top_down_pose). Entities are camera-facing billboards (the quad
## is parallel to the view plane), so the same camera basis that orients a quad also defines its pick frame: see billboard_frame / ray_quad_t.

## Scene units per server px. 0.01 = 1 unit per 100 px (Sprite3D's default pixel_size). A forgotten conversion puts an
## entity at the wrong place instead of looking right by accident, and the engine's default distances stay sane.
const SCALE := 0.01

## Rays flatter than this (cos of the angle to the ground plane) are treated as "never reaches the ground".
const MIN_GROUND_SLOPE := 1e-4
## A ground pick farther than this from the camera is the horizon, not the map.
const MAX_GROUND_PX := 12000.0

## Reference window shape the camera fits (the project's 1600x900 base).
const REFERENCE_ASPECT := 16.0 / 9.0

## Draw-order key of a flat (top-down) token: Node3D.sorting_offset per scene unit of feet z (server y). Blended quads on one plane tie on
## depth, and the offset decides: a LARGER value draws later, i.e. on top (probed on the Compatibility renderer, tools/sort_probe). 100 per unit
## = 1 per server px, far above the distance differences a wide ortho view adds between tokens that overlap on screen.
const SORT_OFFSET_PER_UNIT := 100.0


static func units(px: float) -> float:
	return px * SCALE


## Scene point for a server position, `height_px` above the ground.
static func to_3d(p: Vector2, height_px: float = 0.0) -> Vector3:
	return Vector3(p.x, height_px, p.y) * SCALE


## Server position under a scene point (the height is dropped).
static func to_world(v: Vector3) -> Vector2:
	return Vector2(v.x, v.z) / SCALE


## Height (px) of a scene point above the ground: the `height_px` that to_3d was given.
static func height_px(v: Vector3) -> float:
	return v.y / SCALE


## Scene point `up_px` above the foot at `p` along a billboard's own up axis (screen up, not world up), `right_px` to its
## right: where a pixel of a sprite standing on `p` really is. This is what overlays and tests project, so they land on
## the sprite whatever the camera basis.
static func billboard_point(p: Vector2, frame: Basis, up_px: float, right_px: float = 0.0) -> Vector3:
	return to_3d(p) + frame.y * units(up_px) + frame.x * units(right_px)


## Screen point (the camera's viewport coordinates, the space of event.position and Control rects) of the pixel `up_px`
## above the feet of a billboard standing on `p`; null when it is behind the camera.
static func to_screen(camera: Camera3D, p: Vector2, up_px: float = 0.0) -> Variant:
	var point := billboard_point(p, billboard_frame(camera.global_basis), up_px)
	if camera.is_position_behind(point):
		return null
	return camera.unproject_position(point)


## Transform of the unit quad lying flat on the ground as a disc of `diameter_px` centred on `center_px` (blob shadows,
## ground markers).
static func flat_disc_transform(center_px: Vector2, diameter_px: float) -> Transform3D:
	var d := units(diameter_px)
	return Transform3D(Basis.from_scale(Vector3(d, 1.0, d)), to_3d(center_px))


## Where a ray meets the ground plane, as a server position; null for a ray that points at or above the horizon, starts
## below the ground, or lands beyond `max_px` from its origin.
static func ground_hit(origin: Vector3, dir: Vector3, max_px: float = MAX_GROUND_PX) -> Variant:
	if dir.y >= -MIN_GROUND_SLOPE or origin.y < 0.0:
		return null
	var t := -origin.y / dir.y
	if t * dir.length() / SCALE > max_px:
		return null
	return to_world(origin + dir * t)


## The pick/orientation frame of a view-parallel billboard: x = screen right, y = screen up, z = toward the viewer.
static func billboard_frame(cam_basis: Basis) -> Basis:
	return cam_basis.orthonormalized()


## Distance along the ray (scene units) at which it crosses the billboard standing on `foot` with `rect_px` (px, relative
## to the foot, x right, y UP: a sprite 30 wide and 72 tall is Rect2(-15, 0, 30, 72)); -1.0 for a miss or a quad behind
## the ray origin.
static func ray_quad_t(origin: Vector3, dir: Vector3, foot: Vector3, frame: Basis, rect_px: Rect2) -> float:
	var denom := dir.dot(frame.z)
	if absf(denom) < 1e-6:
		return -1.0
	var t := (foot - origin).dot(frame.z) / denom
	if t <= 0.0:
		return -1.0
	var rel := origin + dir * t - foot
	if not rect_px.has_point(Vector2(rel.dot(frame.x), rel.dot(frame.y)) / SCALE):
		return -1.0
	return t


## Camera transform of the strict top-down view: `distance_px` straight above `focus` (server px), looking down, screen-up toward server -y
## (scene -z): server +x is screen right and +y screen down. (`looking_at(UP)` degenerates when the view axis is parallel to UP, hence the hint.)
static func top_down_pose(focus: Vector2, distance_px: float) -> Transform3D:
	var above := to_3d(focus)
	return Transform3D(Basis.IDENTITY, above + Vector3(0.0, units(distance_px), 0.0)).looking_at(above, Vector3.FORWARD)


## Orthographic `Camera3D.size` (the visible HEIGHT, scene units) that shows `view_height_px` of world top to bottom at `zoom` (1 = a world px is
## a screen px of the reference view, 0.5 = twice as much world): a window narrower than 16:9 grows taller by the
## same factor so the reference width always stays visible.
## `fit_reference_width` false (a phone layout, Config.phone_layout) skips that growth: the caller passes the REAL viewport height as `view_height_px`, so a
## narrow window shows a narrower, taller strip at the scale of a desktop one (a world px stays `zoom` viewport px) instead of a zoomed-out view.
static func ortho_size_units(view_height_px: float, zoom: float, aspect: float, fit_reference_width: bool = true) -> float:
	var narrow := maxf(1.0, REFERENCE_ASPECT / aspect) if aspect > 0.0 and fit_reference_width else 1.0
	return units(view_height_px / maxf(zoom, 1e-3)) * narrow


## The player's zoom (mouse wheel, CameraRig.user_zoom): a multiplier on the look's own zoom, kept inside an ABSOLUTE range of the
## resulting zoom. Zoom 1 = a sprite pixel is a screen px (sharp), beyond it the sprites are magnified (soft); at ZOOM_MIN 0.18 a 1600x900 view shows
## about 8900 x 5000 world px, the whole town. The nearest zoom is ZOOM_MAX on a desktop and ZOOM_MAX_PHONE in the phone layout (Config.phone_layout:
## a small screen wants the characters bigger than 1:1).
const ZOOM_MIN := 0.18
const ZOOM_MAX := 2.0
const ZOOM_MAX_PHONE := 3.0
## The zoom a phone layout starts a map at (the look's own 0.4 draws a 72 px character 29 px tall: too small for a phone).
const PHONE_START_ZOOM := 0.7
## Zoom factor of one wheel notch (wheel up zooms in).
const ZOOM_STEP := 1.12
## Rate of the exponential approach of the shown zoom to the asked one, 1 / s (about 0.2 s to cover 95 % of the way).
const ZOOM_SMOOTH_PER_SEC := 14.0
## The shown zoom snaps onto the target when the two are this close (relative, 0.2 %).
const ZOOM_SNAP := 0.002


## The (smallest, largest) user-zoom multiplier for a look whose own zoom is `look_zoom`: ZOOM_MIN / ZOOM_MAX divided by it, widened so 1 (the
## look's own zoom) is always allowed.
## `max_zoom` is the nearest zoom allowed (ZOOM_MAX, or ZOOM_MAX_PHONE in the phone layout).
static func user_zoom_limits(look_zoom: float, max_zoom: float = ZOOM_MAX) -> Vector2:
	var z := maxf(look_zoom, 1e-3)
	return Vector2(minf(ZOOM_MIN / z, 1.0), maxf(max_zoom / z, 1.0))


## `user_zoom` moved by `steps` wheel notches (positive = closer, fractions allowed for smooth wheels), clamped to user_zoom_limits(look_zoom).
static func zoom_after_steps(user_zoom: float, steps: float, look_zoom: float, max_zoom: float = ZOOM_MAX) -> float:
	var limits := user_zoom_limits(look_zoom, max_zoom)
	return clampf(user_zoom * pow(ZOOM_STEP, steps), limits.x, limits.y)


## One frame of the smoothing: `current` moves toward `target` along a straight line in log space (zooming is multiplicative, so in and out feel
## alike), frame-rate independent, and lands exactly on `target` once within ZOOM_SNAP.
static func smooth_zoom(current: float, target: float, delta: float) -> float:
	if current <= 0.0 or target <= 0.0:
		return target
	var t := 1.0 - exp(-ZOOM_SMOOTH_PER_SEC * maxf(delta, 0.0))
	var next := current * pow(target / current, t)
	if absf(next / target - 1.0) < ZOOM_SNAP:
		return target
	return next


## World px one screen px of the orthographic `camera` covers: size / viewport height (1 / zoom at 16:9). What click targets given in
## screen px must be multiplied by to be world px.
static func px_per_screen_px(camera: Camera3D) -> float:
	return camera.size / SCALE / maxf(camera.get_viewport().get_visible_rect().size.y, 1.0)


## Node3D.sorting_offset of a flat token whose feet are `feet_z_units` along scene z (server y * SCALE): bigger y, drawn later (on top).
static func sort_offset(feet_z_units: float) -> float:
	return feet_z_units * SORT_OFFSET_PER_UNIT


## The camera's screen-right direction on the ground, as a unit server-space vector.
static func right_on_ground(cam_basis: Basis) -> Vector2:
	var r := Vector2(cam_basis.x.x, cam_basis.x.z)
	return r.normalized() if r.length_squared() > 1e-8 else Vector2.RIGHT


## The ground direction (unit server-space vector) that a thumb pushed along `screen` (screen space, +y DOWN, any length;
## ZERO for ~zero input) points at under this camera, so the character walks where the thumb visibly points. Screen-right
## is the camera's right on the ground; screen-up is the camera's forward on the ground (the view is straight down, so
## a ground distance is not foreshortened on screen).
static func ground_dir_from_screen(cam_basis: Basis, screen: Vector2) -> Vector2:
	if screen.length_squared() < 1e-8:
		return Vector2.ZERO
	var right := right_on_ground(cam_basis)
	var forward := Vector2(right.y, -right.x)
	return (right * screen.x + forward * -screen.y).normalized()


## The owner's 1-degree rule (2026-10-25): a heading within this many degrees of the vertical screen axis (straight toward or
## away from the camera) keeps the previous left / right facing; beyond it the facing follows the sign of the horizontal part.
const FACING_VERTICAL_DEG := 1.0
## sin(FACING_VERTICAL_DEG): the |dot(heading, cam_right)| below which the heading counts as vertical.
const FACING_VERTICAL_SIN := 0.0174524064372835


## Whether a sprite drawn facing right should be mirrored for an actor heading `heading` (server px direction) under a
## camera whose ground-right is `cam_right`. The owner's 1-degree rule: a heading whose angle to the vertical axis is below
## FACING_VERTICAL_DEG (straight toward / away from the camera) keeps `previous`, so the sprite does not flicker on a straight
## vertical walk; beyond that it follows the sign of the horizontal component. A zero heading keeps `previous` too. Used for
## static art and for one-row animated sets (SpriteSetDef.is_one_row).
static func facing_left(heading: Vector2, cam_right: Vector2, previous: bool) -> bool:
	if heading.length_squared() < 1e-6:
		return previous
	var d := heading.normalized().dot(cam_right)
	if absf(d) < FACING_VERTICAL_SIN:
		return previous
	return d < 0.0


## Which of `sectors` equal screen sectors (8 = the compass of SpriteSetDef) an actor heading `heading` (server px direction)
## faces under a camera whose ground-right is `cam_right`. Sector 0 faces the viewer, then counter-clockwise on screen: 1 SE,
## 2 E (screen right), 3 NE, 4 N (away), 5 NW, 6 W, 7 SW. The sprite is a screen-parallel card, so only the heading against the
## camera matters: with R = cam_right and T = (-R.y, R.x) the ground direction toward the viewer, the screen angle is
## atan2(h.R, h.T) (0 = toward the viewer, 90 = screen right, 180 = away). `previous` (-1 = none) is kept while the angle stays
## within `hysteresis_deg` of its sector's edge, so a path corner or a shaky camera drag around a boundary does not flicker; a
## (nearly) zero heading keeps `previous`, or faces the viewer (0) when there is none.
static func facing_sector(heading: Vector2, cam_right: Vector2, previous: int = -1, sectors: int = 8, hysteresis_deg: float = 6.0) -> int:
	if heading.length_squared() < 1e-6:
		return previous if previous >= 0 else 0
	var h := heading.normalized()
	var toward_viewer := Vector2(-cam_right.y, cam_right.x)
	var angle := rad_to_deg(atan2(h.dot(cam_right), h.dot(toward_viewer)))
	var width := 360.0 / float(sectors)
	if previous >= 0 and previous < sectors:
		var off := fposmod(angle - width * float(previous) + 180.0, 360.0) - 180.0
		if absf(off) < width * 0.5 + hysteresis_deg:
			return previous
	return posmod(roundi(angle / width), sectors)
