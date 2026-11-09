class_name TestCase
extends RefCounted
## Base class for tests/test_*.gd. Methods named test_* are run by tests/run_tests.gd; `before_each()` (optional)
## runs first. Assertions record a failure and keep going, so one test reports every broken expectation.

var root: Node = null          # the SceneTree root, for tests that need real nodes
var failures: Array = []
var assertions := 0


func assert_true(cond: bool, msg: String = "") -> void:
	assertions += 1
	if not cond:
		failures.append("assert_true failed. %s" % msg)


func assert_false(cond: bool, msg: String = "") -> void:
	assertions += 1
	if cond:
		failures.append("assert_false failed. %s" % msg)


func assert_eq(actual: Variant, expected: Variant, msg: String = "") -> void:
	assertions += 1
	if not _same(actual, expected):
		failures.append("expected %s but got %s. %s" % [var_to_str(expected), var_to_str(actual), msg])


func assert_ne(actual: Variant, unexpected: Variant, msg: String = "") -> void:
	assertions += 1
	if _same(actual, unexpected):
		failures.append("did not expect %s. %s" % [var_to_str(actual), msg])


func assert_almost(actual: float, expected: float, eps: float = 0.001, msg: String = "") -> void:
	assertions += 1
	if absf(actual - expected) > eps:
		failures.append("expected ~%s but got %s. %s" % [expected, actual, msg])


## Vector2 / Vector3 within `eps` of each other (vector == is exact, and float32 round trips are not).
func assert_vec_almost(actual: Variant, expected: Variant, eps: float = 0.001, msg: String = "") -> void:
	assertions += 1
	if typeof(actual) != typeof(expected) or (actual - expected).length() > eps:
		failures.append("expected ~%s but got %s. %s" % [var_to_str(expected), var_to_str(actual), msg])


func assert_null(v: Variant, msg: String = "") -> void:
	assertions += 1
	if v != null:
		failures.append("expected null but got %s. %s" % [var_to_str(v), msg])


func assert_not_null(v: Variant, msg: String = "") -> void:
	assertions += 1
	if v == null:
		failures.append("expected non-null. %s" % msg)


func _same(a: Variant, b: Variant) -> bool:
	# int/float compare numerically (JSON gives floats); everything else structurally.
	if (a is int or a is float) and (b is int or b is float):
		return is_equal_approx(float(a), float(b)) or a == b
	return typeof(a) == typeof(b) and a == b
