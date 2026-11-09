class_name ProcTextures
extends RefCounted
## Small textures generated in code instead of shipped as art: the loot crate, the depleted resource node's stump. Each is built once and shared by every view (static cache), so a billboard can show it like
## any other sprite. The *_image() builders are pure, for tests and tools.

## The 12x12 loot crate: gold fill with a dark 1 px outline (the colours the 2D loot drawing used).
const CRATE_SIZE := Vector2i(12, 12)
const CRATE_FILL := Color("#c9a227")
const CRATE_OUTLINE := Color("#7a5c12")
## The stump left by a gathered resource node: a plain 6x10 trunk.
const STUMP_SIZE := Vector2i(6, 10)
const STUMP_COLOR := Color("#6b4a2f")

static var _crate: Texture2D = null
static var _stump: Texture2D = null


static func crate() -> Texture2D:
	if _crate == null:
		_crate = _texture(crate_image())
	return _crate


static func stump() -> Texture2D:
	if _stump == null:
		_stump = _texture(stump_image())
	return _stump


static func crate_image() -> Image:
	var img := solid_image(CRATE_SIZE, CRATE_OUTLINE)
	img.fill_rect(Rect2i(Vector2i.ONE, CRATE_SIZE - Vector2i(2, 2)), CRATE_FILL)
	return img


static func stump_image() -> Image:
	return solid_image(STUMP_SIZE, STUMP_COLOR)


## A `size` image of one colour, no mipmaps (the finishing step, Assets.texture_from_image, adds them): the one place an
## image is made and filled.
static func solid_image(size: Vector2i, color: Color, format: Image.Format = Image.FORMAT_RGBA8) -> Image:
	var img := Image.create_empty(size.x, size.y, false, format)
	img.fill(color)
	return img


# Finished like the downloaded art (Assets), so the billboard shader samples every token the same way.
static func _texture(img: Image) -> Texture2D:
	return Assets.texture_from_image(img)
