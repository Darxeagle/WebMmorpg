extends TestCase
## PinchTracker: the two-finger pinch as pure maths (states, the scale, ignored fingers, the jitter threshold).

var t: PinchTracker


func before_each() -> void:
	t = PinchTracker.new()


func _two_fingers(a := Vector2(400, 450), b := Vector2(600, 450)) -> void:
	t.press(0, a)
	t.press(1, b)


func test_it_starts_idle_and_one_finger_is_not_a_pinch() -> void:
	assert_eq(t.state(), PinchTracker.State.IDLE)
	assert_false(t.press(0, Vector2(100, 100)), "the first finger starts nothing")
	assert_eq(t.state(), PinchTracker.State.ONE)
	assert_false(t.is_pinching())
	assert_false(t.is_ignored(0), "it is an ordinary tap / swipe finger")
	assert_false(t.drag(0, Vector2(150, 100)), "a lone finger moving is no pinch")
	assert_almost(t.scale(), 1.0)
	assert_false(t.release(0), "and its lift is an ordinary lift")
	assert_eq(t.state(), PinchTracker.State.IDLE)


func test_the_second_finger_starts_the_pinch_and_takes_both_fingers() -> void:
	t.press(0, Vector2(400, 450))
	assert_true(t.press(1, Vector2(600, 450)), "the second finger reports the start")
	assert_eq(t.state(), PinchTracker.State.PINCHING)
	assert_true(t.is_ignored(0) and t.is_ignored(1), "neither finger is a tap now")
	assert_almost(t.scale(), 1.0)


func test_spreading_the_fingers_scales_up_and_pinching_scales_down() -> void:
	_two_fingers()   # 200 px apart
	assert_true(t.drag(1, Vector2(800, 450)))   # 400 px
	assert_almost(t.scale(), 2.0, 1e-6, "twice the distance")
	t.drag(0, Vector2(500, 450))   # 300 px
	assert_almost(t.scale(), 1.5, 1e-6, "either finger moves the distance")
	t.drag(1, Vector2(500, 550))   # 100 px diagonal-ish: sqrt(0 + 100^2)
	assert_almost(t.scale(), 0.5, 1e-6, "pinching in")


func test_the_distance_is_straight_not_per_axis() -> void:
	_two_fingers(Vector2(0, 0), Vector2(300, 400))   # 500
	t.drag(1, Vector2(600, 800))   # 1000
	assert_almost(t.scale(), 2.0, 1e-6)


func test_small_jitter_does_not_zoom_but_a_real_move_follows_exactly() -> void:
	_two_fingers()
	t.drag(1, Vector2(600 + PinchTracker.JITTER_PX - 1.0, 450))
	assert_almost(t.scale(), 1.0, 0.0, "inside the jitter threshold: still 1")
	t.drag(1, Vector2(600 + PinchTracker.JITTER_PX + 8.0, 450))
	assert_almost(t.scale(), (200.0 + PinchTracker.JITTER_PX + 8.0) / 200.0, 1e-6, "past it the scale is the exact ratio, no dead zone left in it")
	t.drag(1, Vector2(605, 450))
	assert_almost(t.scale(), 205.0 / 200.0, 1e-6, "once engaged it keeps following, even back inside the threshold")


func test_lifting_a_finger_ends_the_pinch_and_leaves_the_other_ignored() -> void:
	_two_fingers()
	t.drag(1, Vector2(800, 450))
	assert_true(t.release(1), "the lift is part of the pinch")
	assert_false(t.is_pinching())
	assert_eq(t.state(), PinchTracker.State.IDLE)
	assert_almost(t.scale(), 1.0, 0.0, "the scale is back to 1")
	assert_true(t.is_ignored(0), "the finger still down is nobody's tap or swipe")
	assert_false(t.drag(0, Vector2(500, 500)))
	assert_true(t.release(0), "its lift is ignored too")
	assert_false(t.is_ignored(0), "then it is forgotten")


func test_the_order_of_the_lifts_does_not_matter() -> void:
	_two_fingers()
	assert_true(t.release(0))
	assert_true(t.is_ignored(1))
	assert_true(t.release(1))
	assert_eq(t.state(), PinchTracker.State.IDLE)
	# A fresh pair afterwards is a new pinch from scratch.
	assert_true(t.press(0, Vector2(100, 100)) == false)
	assert_true(t.press(1, Vector2(300, 100)))
	t.drag(1, Vector2(500, 100))
	assert_almost(t.scale(), 2.0, 1e-6)


func test_a_third_finger_is_ignored_until_it_lifts() -> void:
	_two_fingers()
	assert_false(t.press(2, Vector2(100, 100)), "it starts nothing")
	assert_true(t.is_ignored(2))
	t.drag(2, Vector2(900, 900))
	assert_almost(t.scale(), 1.0, 0.0, "it never moves the zoom")
	t.drag(1, Vector2(800, 450))
	assert_almost(t.scale(), 2.0, 1e-6, "the pair still does")
	assert_true(t.release(2), "its lift fires nothing")
	assert_true(t.is_pinching(), "and the pinch goes on")
	assert_false(t.is_ignored(2))


func test_a_third_finger_still_down_after_the_pinch_ends_stays_ignored() -> void:
	_two_fingers()
	t.press(2, Vector2(100, 100))
	t.release(0)
	t.release(1)
	assert_true(t.is_ignored(2))
	assert_true(t.release(2))
	assert_eq(t.state(), PinchTracker.State.IDLE)


func test_unknown_fingers_and_repeated_presses_are_harmless() -> void:
	assert_false(t.release(5))
	assert_false(t.drag(5, Vector2.ONE))
	t.press(0, Vector2(100, 100))
	assert_false(t.press(0, Vector2(100, 100)), "the same finger pressed twice is not a second finger")
	assert_eq(t.state(), PinchTracker.State.ONE)


func test_reset_forgets_every_finger() -> void:
	_two_fingers()
	t.press(2, Vector2.ZERO)
	t.reset()
	assert_eq(t.state(), PinchTracker.State.IDLE)
	assert_false(t.is_ignored(0) or t.is_ignored(1) or t.is_ignored(2))
	assert_almost(t.scale(), 1.0, 0.0)
