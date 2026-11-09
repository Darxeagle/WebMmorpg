class_name PlayerActorView
extends ActorView
## A player token (self or someone else). Every player shares one generated sprite; the halo is tinted per player
## (a hue derived from the id) and the nameplate shows PvP status. The local player always wears a white ring and also
## shows a mana bar (mana is owner-only on the wire).

# The hardcoded player art is bundled so a player always renders, even before (or without) the static host. It is also the
# fallback when the bundled animated set (Assets.player_set_path()) is absent or fails validation.
const SPRITE: Texture2D = preload("res://assets/player/player_sprite.png")
const BLOB: Texture2D = preload("res://assets/player/player_blob.png")

var player: PlayerModel = null
var is_self := false


func bind_player(p_model: PlayerModel, p_state: GameState, p_is_self: bool) -> void:
	player = p_model
	is_self = p_is_self
	bind(p_model, p_state)


func _sprite_texture() -> Texture2D:
	return SPRITE

func _blob_texture() -> Texture2D:
	return BLOB

## The one bundled set every player wears, once its files exist and are valid; until then (or if they fail) the static
## sprite above is the look.
func _sprite_set() -> SpriteSetDef:
	return Assets.player_sprite_set()


func _is_selected() -> bool:
	return is_self or state.targeting.target_id == player.id


func _ring_color() -> Color:
	return Color.WHITE if is_self else SELECTION_COLOR


func _is_player_token() -> bool:
	return true


## The base ring's colour under the base-disc token style: the name's PvP colour (purple flagged, red PK) and a paper cream for everyone else, not
## the halo's per-id neon hue (a Warlord-set player has no halo today, so the hue is no cue anyone has).
func shadow_color() -> Color:
	if not is_bound():
		return Color.BLACK
	var name_color := _name_color()
	return TokenStyle.mute_color(Color("#e8dcb8") if name_color == Color.WHITE else name_color, BillboardBody.style.halo_mute)


func _outline_color() -> Color:
	if BillboardBody.style.has_player_halo():
		return BillboardBody.style.player_halo_color   # the style's own halo colour for players (p2w: #EEEEEE)
	# hsl(hue, 100%, 50%) == hsv(hue, 1, 1); the golden-angle step spreads neighbouring ids apart.
	var hue := roundf(fposmod(float(player.id) * 137.508, 360.0))
	return Color.from_hsv(hue / 360.0, 1.0, 1.0)


## White by default; purple while Flagged (freely attackable without force), red once PK. PK wins when both, as the
## more severe/persistent status.
func _name_color() -> Color:
	if player.is_pk:
		return Color("#ff3b3b")
	if player.is_flagged:
		return Color("#c04cff")
	return Color.WHITE


func _draw_after_level(canvas: CanvasItem) -> void:
	# Only the local player ever has mana, and nothing is drawn until the first ManaUpdate lands.
	if not is_self or not player.has_mana or player.max_mp <= 0.0:
		return
	_draw_bar(canvas, -mana_bar_offset(), 3.0, Color("#242b45"), Color("#4d94ff"), Fmt.ratio(player.mp, player.max_mp))
