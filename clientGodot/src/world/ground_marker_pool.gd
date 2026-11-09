class_name GroundMarkerPool
extends RefCounted
## A pool of GroundMarker scene instances under one parent, all in one draw tier: what DecalsLayer and EffectsLayer share
## instead of each keeping its own "grow on demand, hide the rest" bookkeeping. take() hands out a hidden marker (reusing
## a released one, or instancing a new one under the parent); release() hides it and keeps it for the next take(). Markers
## are never freed while the parent lives: an unused one just stays hidden in the tree.
##
## The parent must be in the tree before a taken marker is shown (GroundMarker sets its material up in _ready).

const MARKER_SCENE := preload("res://src/world/ground_marker.tscn")

var _parent: Node3D
var _band: int
var _all: Array[GroundMarker] = []
var _free: Array[GroundMarker] = []


## Markers will be children of `parent` (at the origin of the world) in the `band` tier (RenderBands.*).
func _init(parent: Node3D, band: int = RenderBands.GROUND_MARKER) -> void:
	_parent = parent
	_band = band


## A hidden marker for the caller to show and later release.
func take() -> GroundMarker:
	if not _free.is_empty():
		return _free.pop_back()
	var marker: GroundMarker = MARKER_SCENE.instantiate()
	marker.render_band = _band
	_parent.add_child(marker)
	_all.append(marker)
	return marker


## Hides `marker` (one of this pool's) and makes it available to the next take().
func release(marker: GroundMarker) -> void:
	marker.hide_marker()
	if _all.has(marker) and not _free.has(marker):
		_free.append(marker)


## Markers created so far (shown or not).
func size() -> int:
	return _all.size()


## Markers currently taken.
func in_use() -> int:
	return _all.size() - _free.size()
