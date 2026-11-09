class_name Wire
extends RefCounted
## Helpers for reading server JSON.
##
## Godot's JSON parser returns EVERY number as a float, so `-5` arrives as -5.0, and a Dictionary keyed by
## int will not find a float key. Always pass ids through `Wire.id()` / int() before using them as keys,
## and always send integer fields (ids, coordinates, counts) as real ints: System.Text.Json on the server
## rejects "5.0" for an Int32 property.

## Removes every Dictionary entry whose value is JSON null, recursively and IN PLACE (arrays are walked, their own
## null elements are left alone). The server sends explicit nulls all the time ("slot": null for a bag item, a null
## description...), and in GDScript `int(null)` / `float(null)` / `String(null)` are script ERRORS, not 0 / "" the way
## JS treats null/undefined as falsy. With the nulls gone at the network boundary, `d.get(key, default)` means
## "absent or null -> default" everywhere downstream.
static func strip_nulls(value: Variant) -> Variant:
	if value is Dictionary:
		var d: Dictionary = value
		for k in d.keys():
			var v: Variant = d[k]
			if v == null:
				d.erase(k)
			elif v is Dictionary or v is Array:
				strip_nulls(v)
	elif value is Array:
		for item in value:
			if item is Dictionary or item is Array:
				strip_nulls(item)
	return value


## {x,y,z} -> Vector2 (z is always 0 on the wire; the client is 2D).
static func vec(d: Variant) -> Vector2:
	if d is Dictionary:
		return Vector2(float(d.get("x", 0.0)), float(d.get("y", 0.0)))
	return Vector2.ZERO


## Like vec(), but keeps "absent/null" distinguishable (returns null).
static func opt_vec(d: Variant) -> Variant:
	if d is Dictionary:
		return vec(d)
	return null


## "No id" sentinel. NPC ids are NEGATIVE ints (-1 is a real NPC), so -1 can't mean "none" here.
const NO_ID := -2147483648


static func id(v: Variant) -> int:
	return int(v)


## Null/missing-safe typed getters: JSON null (or an absent key) falls back to `default` instead of becoming 0/"".
static func num(d: Dictionary, key: String, default: float = 0.0) -> float:
	var v: Variant = d.get(key)
	return float(v) if v != null else default


static func text(d: Dictionary, key: String, default: String = "") -> String:
	var v: Variant = d.get(key)
	return String(v) if v != null else default


static func flag(d: Dictionary, key: String, default: bool = false) -> bool:
	var v: Variant = d.get(key)
	return bool(v) if v != null else default


## Vector2 -> {x,y,z} with integer coordinates, the shape MoveRequest/CastSkillStart expect.
static func point(v: Vector2) -> Dictionary:
	return {"x": int(roundf(v.x)), "y": int(roundf(v.y)), "z": 0}


## Reads a field that ASP.NET might serialize PascalCase or camelCase (the web client dual-reads AuthResult).
static func either(d: Dictionary, camel: String, pascal: String, default: Variant = null) -> Variant:
	if d.has(camel):
		return d[camel]
	if d.has(pascal):
		return d[pascal]
	return default


## "#rrggbb" / "#rgb" / CSS-ish color strings from the server -> Color (falls back to `fallback`).
static func color(s: Variant, fallback: Color = Color.WHITE) -> Color:
	if s is String and s != "":
		var c := Color.from_string(s, Color(0, 0, 0, 0))
		# from_string returns the supplied default for garbage; (0,0,0,0) is our "invalid" sentinel.
		if c != Color(0, 0, 0, 0) or s.to_lower() == "transparent":
			return c
	return fallback
