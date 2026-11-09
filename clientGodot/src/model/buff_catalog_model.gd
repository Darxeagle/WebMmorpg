class_name BuffCatalogModel
extends RefCounted
## Client-side cache of every buff's tooltip content (display name + effect lines), sent once per connection
## (BuffCatalog) and looked up by buffId when a buff chip needs a hover tooltip.

## buffId -> { name: String, tooltipLines: Array of { depth, text } }
var _by_buff_id: Dictionary = {}


func set_catalog(entries: Variant) -> void:
	_by_buff_id.clear()
	if not entries is Array:
		return
	for e in entries:
		_by_buff_id[String(e.get("buffId", ""))] = {
			"name": String(e.get("name", "")),
			"tooltipLines": e.get("tooltipLines", []),
		}


## The catalog entry for a buffId, or an empty Dictionary if unknown (catalog not here yet, or a stale id).
func get_entry(buff_id: String) -> Dictionary:
	return _by_buff_id.get(buff_id, {})


func clear() -> void:
	_by_buff_id.clear()
