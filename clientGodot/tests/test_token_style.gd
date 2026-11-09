extends TestCase
## TokenStyle (how tokens and their ground shadows are drawn): the presets, the pure helpers (cast shadow shape, mute, ink padding), the plumbing to the
## sprite shader's uniforms (BillboardBody.set_style) and to the shadow batch, and that the DEFAULT style leaves every token as it was.
## The pictures are the gallery's job (`--only=tokens`).

const BODY_SCENE := "res://src/world/billboard_body.tscn"

var _nodes: Array[Node] = []
var _saved_token_style := ""


func before_each() -> void:
	_saved_token_style = Config.token_style
	Config.token_style = "auto"
	BillboardBody.set_style(TokenStyle.DEFAULT, 1.0, root.get_tree())


func after_each() -> void:
	BillboardBody.set_style(TokenStyle.DEFAULT, 1.0, root.get_tree())
	Config.token_style = _saved_token_style
	await MapFixtures.free_nodes(_nodes, root.get_tree())


func _body() -> BillboardBody:
	var body: BillboardBody = (load(BODY_SCENE) as PackedScene).instantiate()
	root.add_child(body)
	_nodes.append(body)
	return body


func _tex(w: int, h: int) -> ImageTexture:
	var img := Image.create(w, h, false, Image.FORMAT_RGBA8)
	img.fill(Color(1, 1, 1, 1))
	return ImageTexture.create_from_image(img)


func _param(body: BillboardBody, name: String) -> Variant:
	return (body.material_override as ShaderMaterial).get_shader_parameter(name)


func test_the_default_style_is_today_and_every_other_preset_changes_something() -> void:
	assert_true(TokenStyle.DEFAULT.is_default())
	assert_eq(TokenStyle.for_id(&"default"), TokenStyle.DEFAULT)
	assert_eq(TokenStyle.for_id("nonsense"), TokenStyle.DEFAULT, "an unknown id is the default")
	assert_eq(TokenStyle.for_id(&""), TokenStyle.DEFAULT)
	for id in TokenStyle.IDS:
		assert_true(TokenStyle.is_known(id), "%s is known" % id)
		assert_eq(TokenStyle.for_id(id).id, id, "%s answers to its own id" % id)
		if id != &"default":
			assert_false(TokenStyle.for_id(id).is_default(), "%s is an experiment" % id)
	assert_false(TokenStyle.is_known("sepia"))


func test_the_presets_combine_the_building_blocks_as_documented() -> void:
	var p1 := TokenStyle.for_id(&"p1")
	assert_true(p1.desat > 0.0 and p1.ink_px == 0.0 and p1.shadow == TokenStyle.Shadow.CAST, "P1 = grade + cast shadow, no ink")
	var p2 := TokenStyle.for_id(&"p2")
	assert_true(p2.desat > 0.0 and p2.ink_px > 0.0 and p2.shadow == TokenStyle.Shadow.CAST, "P2 = grade + ink + cast shadow")
	var p3 := TokenStyle.for_id(&"p3")
	assert_true(p3.shadow == TokenStyle.Shadow.BASE and not p3.halo and p3.scale > 1.0, "P3 = a flat base under a larger sprite, no halo")
	for id in TokenStyle.PRESET_IDS:
		assert_true(TokenStyle.for_id(id).halo_mute <= 0.5 or not TokenStyle.for_id(id).halo, "%s keeps the hostility hue readable (muted, not erased)" % id)


func test_a_cast_shadow_is_as_long_as_the_figure_is_tall() -> void:
	# Physical scale: a 72 px figure is a 175 cm person, 0.05 px per cm like the buildings' shadows -> 8.75 px.
	var physical := TokenStyle.for_id("cast:shadow_px_per_cm=0.05")
	assert_almost(physical.cast_length_px(72.0), 8.75, 0.001)
	assert_almost(physical.cast_length_px(144.0), 17.5, 0.001, "twice as tall, twice the shadow")
	assert_almost(physical.cast_length_px(-5.0), 0.0, 0.0, "no negative length")
	assert_almost(TokenStyle.for_id(&"cast").cast_length_px(72.0), 72.0 * TokenStyle.CM_PER_PX * 0.12, 0.001, "the preset's readable exaggeration")
	assert_almost(TokenStyle.LIGHT_DIR.length(), 1.0, 0.0001)
	assert_eq(TokenStyle.LIGHT_DIR, ObjectZones.SHADOW_DIR, "the one light of the parchment look")


func test_a_spec_is_a_preset_with_fields_changed() -> void:
	var tuned := TokenStyle.for_id("p2:ink_px=1.5;desat=0.1;shadow=blob")
	var p2 := TokenStyle.for_id(&"p2")
	assert_almost(tuned.ink_px, 1.5, 0.0001)
	assert_almost(tuned.desat, 0.1, 0.0001)
	assert_eq(tuned.shadow, TokenStyle.Shadow.BLOB)
	assert_almost(tuned.fade, p2.fade, 0.0, "what the spec does not name is the preset's")
	assert_almost(p2.ink_px, 1.0, 0.0001, "the preset itself is untouched")
	assert_eq(TokenStyle.for_id("p3:halo=true").halo, true)
	assert_eq(TokenStyle.for_id("nonsense:ink_px=2"), TokenStyle.DEFAULT, "an unknown base is the default")
	assert_true(TokenStyle.is_known("p1:desat=0.2") and not TokenStyle.is_known("zzz:desat=0.2"))
	assert_almost(TokenStyle.for_id("p1:no_such_key=3;desat=0.3").desat, 0.3, 0.0001, "an unknown key is skipped, the rest still applies")


func test_the_cast_shape_starts_behind_the_feet_and_reaches_the_length() -> void:
	var shape := ShadowBatch.cast_shape(10.0, 9.0)
	# From 0.9 x 10 behind the feet to 10 + 9 ahead: 9 + 19 = 28 long, so semi-major 14, centred 5 px ahead of the feet.
	assert_almost(float(shape["semi_major"]), 14.0, 0.0001)
	assert_almost(float(shape["offset"]), 5.0, 0.0001)
	assert_almost(float(shape["semi_minor"]), 10.0, 0.0001)
	assert_almost(float(shape["feet_u"]), 0.5 - 5.0 / 28.0, 0.0001, "the feet's place along the long axis")
	var round_shape := ShadowBatch.cast_shape(10.0, 0.0)
	assert_true(float(round_shape["semi_major"]) < 10.5 and float(round_shape["semi_major"]) > 9.0, "no height, a nearly round blob")
	assert_true(float(shape["feet_u"]) < 0.5 and float(shape["feet_u"]) > 0.0)


func test_the_cast_transform_turns_the_long_axis_toward_the_light_and_moves_the_centre() -> void:
	var shape := ShadowBatch.cast_shape(10.0, 9.0)
	var t := ShadowBatch.cast_transform(Vector2(100, 200), shape)
	var along := t.basis.x
	assert_almost(along.length(), WorldSpace.units(28.0), 0.0001, "the quad is as long as the ellipse")
	assert_almost(Vector2(along.x, along.z).normalized().dot(TokenStyle.LIGHT_DIR), 1.0, 0.0001, "pointing the way the buildings' shadows fall")
	assert_almost(t.basis.z.length(), WorldSpace.units(20.0), 0.0001)
	assert_almost(t.basis.x.dot(t.basis.z), 0.0, 0.00001, "the two axes are perpendicular")
	var centre := WorldSpace.to_world(t.origin)
	assert_vec_almost(centre, Vector2(100, 200) + TokenStyle.LIGHT_DIR * 5.0, 0.001, "centred 5 px along the light from the feet")
	assert_almost(t.origin.y, 0.0, 0.0, "on the ground")


func test_a_tilted_light_turns_the_axis_with_it() -> void:
	var shape := ShadowBatch.cast_shape(8.0, 8.0)
	var t := ShadowBatch.cast_transform(Vector2.ZERO, shape, Vector2.RIGHT)
	assert_almost(t.basis.x.normalized().x, 1.0, 0.0001)
	assert_almost(t.basis.x.normalized().z, 0.0, 0.0001)


func test_mute_keeps_the_hue_and_takes_saturation_and_brightness() -> void:
	var red := Color("#ff3b3b")
	var same := TokenStyle.mute_color(red, 0.0)
	assert_true(same.is_equal_approx(red), "0 = untouched")
	var muted := TokenStyle.mute_color(red, 0.5)
	assert_true(muted.r > muted.g and muted.r > muted.b, "still red")
	assert_true(muted.s < red.s, "less saturated")
	assert_true(muted.v < red.v, "a touch darker")
	assert_almost(muted.a, 1.0, 0.0, "alpha is kept")


func test_the_ink_pad_follows_the_zoom_and_is_zero_without_ink() -> void:
	assert_almost(TokenStyle.DEFAULT.ink_pad_px(0.4), 0.0, 0.0)
	var ink := TokenStyle.for_id(&"ink")
	assert_almost(ink.ink_pad_px(1.0), 2.0, 0.0001, "1 screen px at zoom 1: one px and a texel")
	assert_almost(ink.ink_pad_px(0.4), 4.0, 0.0001, "1 screen px is 2.5 world px at zoom 0.4: rounded up, plus a texel")
	assert_true(ink.ink_pad_px(0.0) < 100.0, "a zero zoom does not blow up")


func test_the_shadow_tint_depends_on_the_shadow_kind() -> void:
	assert_eq(TokenStyle.DEFAULT.shadow_tint(), Color.BLACK)
	assert_eq(TokenStyle.for_id(&"cast").shadow_tint(), TokenStyle.SHADOW_TINT)
	assert_eq(TokenStyle.for_id(&"marker").shadow_tint(), TokenStyle.INK)


func test_the_parchment_look_keeps_the_default_tokens_and_make_takes_one() -> void:
	assert_eq(MapLook.PARCHMENT.tokens, TokenStyle.DEFAULT, "the shipped look does not change the tokens: the experiments are opt-in")
	var look := MapLook.make(&"x", MapLook.PAPER, 0.4, TokenStyle.for_id(&"p2"))
	assert_eq(look.tokens.id, &"p2")


func test_the_tokens_override_beats_the_look_and_an_unknown_id_is_ignored() -> void:
	var look := MapLook.PARCHMENT
	assert_eq(WorldView.token_style_for(look), TokenStyle.DEFAULT, "auto: the look's own")
	Config.token_style = "p1"
	assert_eq(WorldView.token_style_for(look).id, &"p1")
	assert_eq(WorldView.token_style_for(MapLook.make(&"x", MapLook.PAPER)).id, &"p1", "the override is for every look")
	Config.token_style = "nonsense"
	assert_eq(WorldView.token_style_for(look), TokenStyle.DEFAULT, "an unknown id falls back to the look")
	assert_eq(WorldView.token_style_for(null), TokenStyle.DEFAULT)


func test_the_default_style_leaves_the_quad_and_the_uniforms_as_they_were() -> void:
	var body := _body()
	body.show_texture(_tex(30, 72), null, false, Color.WHITE)
	assert_eq(body.quad_rect_px().size, Vector2(38, 80), "the sprite plus the 4 px halo padding per side, as before")
	assert_eq(_param(body, "halo_uv_rect"), Vector4(0, 0, 1, 1), "the halo fills the quad")
	assert_true(_param(body, "tok_ink_px") == null or float(_param(body, "tok_ink_px")) == 0.0, "no ink")
	assert_true(_param(body, "tok_scale") == null or float(_param(body, "tok_scale")) == 1.0)


func test_an_ink_style_pads_the_quad_and_a_style_change_reaches_bodies_in_the_tree() -> void:
	var body := _body()
	body.show_texture(_tex(30, 72), null, false, Color.WHITE)
	var before := body.quad_rect_px().size
	BillboardBody.set_style(TokenStyle.for_id(&"ink"), 0.4, root.get_tree())
	assert_almost(float(_param(body, "tok_ink_px")), 1.0, 0.0001)
	assert_eq(body.quad_rect_px().size, before + Vector2.ONE * 8.0, "padded by ink_pad_px(0.4) = 4 per side")
	assert_eq(body.pick_rect_px().size, Vector2(30, 72), "what is clickable is the sprite, as before")
	var late := _body()
	late.show_texture(_tex(30, 72), null, false, Color.WHITE)
	assert_eq(late.quad_rect_px().size, before + Vector2.ONE * 8.0, "a body made later is born in the style")
	BillboardBody.set_style(TokenStyle.DEFAULT, 1.0, root.get_tree())
	assert_eq(body.quad_rect_px().size, before, "and back")
	assert_almost(float(_param(body, "tok_ink_px")), 0.0, 0.0)


func test_a_style_without_halo_draws_none_and_gives_it_back_with_the_default() -> void:
	var body := _body()
	var halo := _tex(40, 80)
	body.show_texture(_tex(30, 72), halo, false, Color.RED)
	assert_almost(float(_param(body, "halo_on")), 1.0, 0.0)
	BillboardBody.set_style(TokenStyle.for_id(&"marker"), 0.4, root.get_tree())
	assert_almost(float(_param(body, "halo_on")), 0.0, 0.0, "the base disc carries the hostility colour instead")
	assert_almost(float(_param(body, "tok_scale")), TokenStyle.for_id(&"marker").scale, 0.0001)
	BillboardBody.set_style(TokenStyle.DEFAULT, 1.0, root.get_tree())
	assert_almost(float(_param(body, "halo_on")), 1.0, 0.0, "the halo is back")


func test_a_disc_body_is_never_scaled_or_graded_by_the_style() -> void:
	# The fallback disc and the shots' discs are drawn from the quad's UV: they keep their own size (the shader skips tok_scale for disc_mode).
	var body := _body()
	body.show_disc(10.0, Color.RED, Color.BLACK)
	var before := body.quad_rect_px()
	BillboardBody.set_style(TokenStyle.for_id(&"p3"), 0.4, root.get_tree())
	assert_eq(body.quad_rect_px(), before, "same rect")
	assert_almost(float(_param(body, "disc_mode")), 1.0, 0.0)


func test_the_shadow_batch_takes_the_style_into_its_material() -> void:
	var batch := (load("res://src/world/shadow_batch.tscn") as PackedScene).instantiate() as ShadowBatch
	root.add_child(batch)
	_nodes.append(batch)
	var material := batch.material_override as ShaderMaterial
	batch.set_style(TokenStyle.for_id(&"cast"))
	assert_almost(float(material.get_shader_parameter("shadow_mode")), 1.0, 0.0)
	assert_eq(batch.style.id, &"cast")
	batch.set_style(TokenStyle.for_id(&"marker"))
	assert_almost(float(material.get_shader_parameter("shadow_mode")), 2.0, 0.0)
	batch.set_style(null)
	assert_almost(float(material.get_shader_parameter("shadow_mode")), 0.0, 0.0, "null = the plain blob")
	assert_eq(batch.style, TokenStyle.DEFAULT)


func test_p2w_gives_players_a_light_grey_halo_ring_and_p2_stays_as_it_was() -> void:
	var p2 := TokenStyle.for_id(&"p2")
	var p2w := TokenStyle.for_id(&"p2w")
	assert_false(p2.has_player_halo(), "P2: players keep today's per-id hue")
	assert_true(p2w.has_player_halo())
	assert_eq(p2w.player_halo_color, Color("#eeeeee"), "exactly #EEEEEE")
	assert_eq(p2w.ink_color, p2.ink_color, "the line round the ring is the same dark ink as everyone's")
	assert_almost(p2w.ink_px, p2.ink_px, 0.0, "the same width")
	assert_eq(p2w.shadow, TokenStyle.Shadow.CAST, "P2W is P2 plus the player ring, nothing else")
	assert_true(TokenStyle.for_id("p2:player_outline=white").has_player_halo(), "the spec key does the same on any preset")
	assert_false(TokenStyle.for_id("p2w:player_outline=ink").has_player_halo())


func test_p2ws_draws_the_sprites_own_shadow_in_the_quad() -> void:
	var p2ws := TokenStyle.for_id(&"p2ws")
	assert_true(p2ws.sprite_shadow() and not TokenStyle.for_id(&"p2w").sprite_shadow())
	assert_true(p2ws.has_player_halo(), "P2WS = P2W + the real shadow")
	assert_almost(p2ws.shadow_alpha, 0.6, 0.0001, "a soft shadow, not a strong one")
	assert_vec_almost(p2ws.ground_per_height(), TokenStyle.LIGHT_DIR * (0.12 * TokenStyle.CM_PER_PX), 0.0001, "a point of height h lands this far along the light per px of h")
	assert_eq(p2ws.shadow_tint(), TokenStyle.SHADOW_TINT)
	assert_eq(TokenStyle.for_id("p2:shadow=sprite").shadow, TokenStyle.Shadow.SPRITE)


func test_uv_of_places_a_rect_inside_a_quad_that_reaches_further_below() -> void:
	var sprite := Rect2(-15.0, 0.0, 30.0, 72.0)
	var centred := Rect2(-19.0, -4.0, 38.0, 80.0)
	var plain := TokenSizing.uv_of(sprite, centred)
	var old := TokenSizing.sprite_uv_rect(Vector2(30, 72), Vector2(38, 80))
	assert_almost(plain.position.x, old.position.x, 0.00001, "the same as the centred rule")
	assert_almost(plain.position.y, old.position.y, 0.00001)
	assert_vec_almost(plain.size, old.size, 0.00001)
	var tall := Rect2(-19.0, -20.0, 38.0, 96.0)   # 16 px more below the feet
	var uv := TokenSizing.uv_of(sprite, tall)
	assert_almost(uv.position.y, 4.0 / 96.0, 0.00001, "4 px of quad above the sprite")
	assert_almost(uv.size.y, 72.0 / 96.0, 0.00001)
	assert_eq(TokenSizing.uv_of(sprite, Rect2()), Rect2(0, 0, 1, 1), "an empty quad is the identity")


func test_grow_for_shadow_adds_room_below_and_right_and_nothing_above() -> void:
	var sprite := Rect2(-15.0, 0.0, 30.0, 72.0)
	var quad := Rect2(-19.0, -4.0, 38.0, 80.0)
	var grown := TokenSizing.grow_for_shadow(quad, sprite, Vector2(0.2, 0.2), 2.0)
	# Right edge: 15 + 0.2 * 72 + 2 = 31.4; below: 0.2 * 72 + 2 = 16.4.
	assert_almost(grown.end.x, 31.4, 0.0001)
	assert_almost(grown.position.x, -31.4, 0.0001, "still symmetric about the feet")
	assert_almost(grown.position.y, -16.4, 0.0001)
	assert_almost(grown.end.y, quad.end.y, 0.0001, "the top stays")
	assert_eq(TokenSizing.grow_for_shadow(quad, sprite, Vector2.ZERO, 0.0), quad, "no shadow, no growth")
	var big := Rect2(-60.0, -30.0, 120.0, 150.0)
	assert_eq(TokenSizing.grow_for_shadow(big, sprite, Vector2(0.1, 0.1), 2.0), big, "a quad that already holds it is left alone")


func test_a_sprite_shadow_style_pads_the_quad_and_the_body_reports_it() -> void:
	var body := _body()
	body.show_texture(_tex(30, 72), null, false, Color.WHITE)
	var before := body.quad_rect_px()
	assert_false(body.has_sprite_shadow())
	BillboardBody.set_style(TokenStyle.for_id(&"p2ws"), 0.4, root.get_tree())
	assert_true(body.has_sprite_shadow())
	var after := body.quad_rect_px()
	assert_true(after.end.x > before.end.x and after.position.y < before.position.y, "room to the right and below the feet")
	assert_almost(after.end.y, before.end.y + 0.0, 8.5, "the top only grows by the ink pad")
	assert_eq(body.pick_rect_px().size, Vector2(30, 72), "clicking is still the sprite")
	assert_true(float(_param(body, "tok_shadow").z) > 0.0, "the shader draws it")
	BillboardBody.set_style(TokenStyle.DEFAULT, 1.0, root.get_tree())
	assert_false(body.has_sprite_shadow())
	assert_eq(body.quad_rect_px(), before, "and back")
	assert_almost(float(_param(body, "tok_shadow").z), 0.0, 0.0)


func test_a_player_body_gets_the_halo_ring_uniforms_and_an_npc_body_does_not() -> void:
	var player := _body()
	var npc := _body()
	player.set_player_token(true)
	BillboardBody.set_style(TokenStyle.for_id(&"p2w"), 0.4, root.get_tree())
	var ring := _param(player, "tok_vhalo") as Vector4
	assert_almost(ring.w, TokenStyle.HALO_WORLD_PX * 0.4, 0.0001, "as wide as a baked halo, in screen px")
	assert_vec_almost(Vector3(ring.x, ring.y, ring.z), Vector3(TokenStyle.PLAYER_WHITE.r, TokenStyle.PLAYER_WHITE.g, TokenStyle.PLAYER_WHITE.b), 0.0001)
	assert_almost(float(_param(player, "tok_halo_keep")), 1.0, 0.0, "the light grey is not graded again")
	assert_almost((_param(npc, "tok_vhalo") as Vector4).w, 0.0, 0.0, "an NPC has its own halo texture and no virtual ring")
	assert_almost(float(_param(npc, "tok_halo_keep")), 0.0, 0.0)
	assert_true((_param(player, "tok_ink") as Color).is_equal_approx(_param(npc, "tok_ink") as Color), "ONE outline colour and path: the same ink uniform for both")
	assert_almost(float(_param(player, "tok_ink_px")), float(_param(npc, "tok_ink_px")), 0.0, "the same width")
	player.set_player_token(false)
	assert_almost((_param(player, "tok_vhalo") as Vector4).w, 0.0, 0.0, "marking changes the live material")


func test_the_batch_leaves_a_token_that_shadows_itself_alone_and_keeps_the_rest() -> void:
	var batch := (load("res://src/world/shadow_batch.tscn") as PackedScene).instantiate() as ShadowBatch
	root.add_child(batch)
	_nodes.append(batch)
	batch.set_style(TokenStyle.for_id(&"p2ws"))
	assert_almost(float((batch.material_override as ShaderMaterial).get_shader_parameter("shadow_mode")), 0.0, 0.0, "the batch itself draws plain blobs (shots, tokens without art)")
