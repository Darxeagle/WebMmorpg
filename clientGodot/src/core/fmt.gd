class_name Fmt
extends RefCounted
## Tiny number/text formatting helpers shared by the HUD and the text builders in src/logic.

## JS-style number to string: 33.0 -> "33", 33.5 -> "33.5" (the server sends every number as a JSON float).
static func num(v: Variant) -> String:
	if v == null:
		return "-"
	var f := float(v)
	if is_equal_approx(f, roundf(f)):
		return str(int(roundf(f)))
	return String.num(f, 2)


## 1500.0 -> "1.5" (cooldown/duration seconds with one decimal, JS `(ms / 1000).toFixed(1)`).
static func seconds(ms: float) -> String:
	return "%.1f" % (ms / 1000.0)


## Clamp a ratio into 0..1, treating a non-positive denominator as 0.
static func ratio(value: float, maximum: float) -> float:
	if maximum <= 0.0:
		return 0.0
	return clampf(value / maximum, 0.0, 1.0)
