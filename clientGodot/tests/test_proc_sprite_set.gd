extends TestCase
## ProcSpriteSet: the synthetic animated set the tests, the UI sheet and the gallery draw. It has to be a VALID set (the same
## parser the real ones go through), keep its clear border, and its wedge has to point the way the sector faces on the screen,
## because that is how a human checks the direction table by eye.


func before_each() -> void:
	Assets.clear_sprite_sets()


func after_each() -> void:
	Assets.clear_sprite_sets()


func test_the_default_set_is_a_valid_five_row_set_with_three_mirrored_directions() -> void:
	var built := ProcSpriteSet.build()
	var def: SpriteSetDef = built["def"]
	assert_eq(def.cell, Vector2i(32, 32))
	assert_eq(def.pivot, Vector2(16, 28))
	assert_eq(def.sheet_size(0), Vector2i(192, 160), "6 poses x 5 rows of 32 px")
	assert_eq((built["images"][0] as Image).get_size(), Vector2i(192, 160))
	assert_eq((built["sheets"][0] as Texture2D).get_size(), Vector2(192, 160))
	assert_eq(def.stored, PackedStringArray(["S", "SE", "E", "NE", "N"]))
	assert_eq(def.dir_entry(6), Vector2i(2, 1), "W is E flipped")
	for known in [&"idle", &"walk", &"attack", &"hit"]:
		assert_not_null(def.clip(known), "the default clips: %s" % known)
	assert_null(def.clip(&"gather"), "and no gather clip unless asked for")
	assert_eq(SpriteSetDef.validate(built["json"]), [] as Array[String], "complete: every field the format's rules require")
	assert_eq(def.pick.size.y, def.plate_height, "the pick is as tall as the plate")
	assert_almost(def.pick.position.x, -def.pick.size.x / 2.0, 1e-5)


func test_every_cell_keeps_its_border_clear() -> void:
	var built := ProcSpriteSet.build({"cell": Vector2i(48, 48), "stored": ["S", "SE", "E", "NE", "N", "NW", "W", "SW"]})
	var img: Image = built["images"][0]
	var b := ProcSpriteSet.BORDER_PX
	var painted := 0
	for row in 8:
		for col in 6:
			for y in 48:
				for x in 48:
					var px := img.get_pixel(col * 48 + x, row * 48 + y)
					if x < b or y < b or x >= 48 - b or y >= 48 - b:
						if px.a != 0.0:
							assert_true(false, "cell %d,%d has paint in its %d px border at %d,%d" % [col, row, b, x, y])
							return
					elif px.a > 0.0:
						painted += 1
	assert_true(painted > 8 * 6 * 200, "and there is a figure inside (%d painted pixels)" % painted)
	assert_true(true, "borders clear")


func test_the_wedge_points_the_way_the_sector_faces_on_the_screen() -> void:
	var all := ["S", "SE", "E", "NE", "N", "NW", "W", "SW"]
	var built := ProcSpriteSet.build({"cell": Vector2i(64, 64), "stored": all})
	var img: Image = built["images"][0]
	var def: SpriteSetDef = built["def"]
	for row in 8:
		var sector := SpriteSetDef.COMPASS.find(all[row])
		var sum := Vector2.ZERO
		var count := 0
		for y in 64:
			for x in 64:
				var px := img.get_pixel(x, row * 64 + y)   # the idle pose is column 0
				if px.a > 0.5 and px.r > 0.95 and px.g > 0.95 and px.b > 0.95:
					sum += Vector2(x, y)
					count += 1
		assert_true(count > 10, "%s has a white wedge (%d px)" % [all[row], count])
		# The wedge's centre of mass against the figure's centre (the middle of the body above the feet).
		var centre := Vector2(def.pivot.x, def.pivot.y - (def.pick.size.y / 2.0))
		var offset := sum / float(maxi(count, 1)) - centre
		var want := ProcSpriteSet.wedge_direction(sector)
		assert_true(offset.length() > 1.0 and offset.normalized().dot(want) > 0.8, "%s: wedge at %s from the centre, wanted toward %s" % [all[row], offset, want])


func test_the_wedge_directions_are_the_screen_compass() -> void:
	assert_vec_almost(ProcSpriteSet.wedge_direction(0), Vector2(0, 1), 1e-5, "S: down the screen, at the viewer")
	assert_vec_almost(ProcSpriteSet.wedge_direction(2), Vector2(1, 0), 1e-5, "E: right")
	assert_vec_almost(ProcSpriteSet.wedge_direction(4), Vector2(0, -1), 1e-5, "N: up, away")
	assert_vec_almost(ProcSpriteSet.wedge_direction(6), Vector2(-1, 0), 1e-5, "W: left")
	assert_vec_almost(ProcSpriteSet.wedge_direction(1), Vector2(1, 1).normalized(), 1e-5, "SE: down-right")
	assert_vec_almost(ProcSpriteSet.wedge_direction(11), ProcSpriteSet.wedge_direction(3), 1e-5, "wraps")


func test_the_hue_tells_the_sector() -> void:
	var hues := {}
	for sector in 8:
		hues[snappedf(ProcSpriteSet.sector_color(sector).h, 0.001)] = true
	assert_eq(hues.size(), 8)
	assert_eq(ProcSpriteSet.sector_color(8), ProcSpriteSet.sector_color(0))


func test_sheets_can_be_split_and_poses_and_clips_replaced() -> void:
	var built := ProcSpriteSet.build({"id": "split", "poses": ["idle", "step_a", "windup", "strike"],
			"sheets": [["idle", "step_a"], ["windup", "strike"]]})
	var def: SpriteSetDef = built["def"]
	assert_eq(def.sheet_count(), 2)
	assert_eq(def.sheet_size(1), Vector2i(64, 160))
	assert_eq(def.pose_cell(&"windup"), Vector2i(1, 0))
	assert_eq(built["sheets"].size(), 2)
	assert_true(def.sheet_url(0).ends_with("/split.0.png") and def.sheet_url(1).ends_with("/split.1.png"))
	assert_true(def.clip(&"attack") != null and def.clip(&"walk") == null and def.clip(&"hit") == null, "clips whose poses the set lacks are left out")
	assert_eq(ProcSpriteSet.default_clips(["idle"]).keys(), ["idle"])
	assert_eq(ProcSpriteSet.default_clips(["idle", "step_a", "step_b"], true).keys(), ["idle", "walk", "gather"], "the gather clip needs the two step poses")
	assert_eq(ProcSpriteSet.default_clips(["idle", "step_a"], true).keys(), ["idle"], "and is left out without them (walk needs step_b too)")


func test_the_gather_option_adds_the_gather_clip() -> void:
	var def: SpriteSetDef = ProcSpriteSet.build({"gather": true})["def"]
	var gather := def.clip(&"gather")
	assert_not_null(gather)
	assert_eq(gather.frame_count(), 2)
	assert_true(gather.loop)
	assert_eq(def.clip(&"walk").frame_count(), 4, "next to the default clips")


func test_two_builds_never_share_sheet_urls() -> void:
	var a: SpriteSetDef = ProcSpriteSet.build()["def"]
	var b: SpriteSetDef = ProcSpriteSet.build()["def"]
	assert_ne(a.sheet_url(0), b.sheet_url(0), "so registering one never replaces the textures of the other")


func test_register_hands_the_set_to_assets_under_an_art_url() -> void:
	var built := ProcSpriteSet.register("/art-cache/proc_a.png", {"id": "proc_a"})
	assert_true(Assets.sprite_set_for("/art-cache/proc_a.png") == built["def"])
	assert_true(Assets.sprite_sheet(built["def"], 0) == built["sheets"][0])
