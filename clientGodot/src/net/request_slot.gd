class_name RequestSlot
extends RefCounted
## One in-flight request/response exchange over the shared socket (auth, character list/create/select). The
## Session sends the packet, then `await slot.wait()`; the message handler resolves it with the reply, or a
## connection close rejects it so nothing hangs forever. Port of the web client's _pendingAuth/_pendingCharList/...
## promises.

signal _completed(result: Dictionary)

var pending := false


## Marks the slot as awaiting a reply. Call BEFORE sending, then `await wait()`.
func begin() -> void:
	pending = true


## Resolves to { ok: bool, value: Variant, error: String, offline?: bool (only on failure) }.
func wait() -> Dictionary:
	var result: Dictionary = await _completed
	return result


func resolve(value: Variant = null) -> void:
	if not pending:
		return
	pending = false
	_completed.emit({"ok": true, "value": value, "error": ""})


## `offline` = the failure was connectivity (socket closed / timed out), not the server answering "no".
func reject(error: String, offline: bool = false) -> void:
	if not pending:
		return
	pending = false
	_completed.emit({"ok": false, "value": null, "error": error, "offline": offline})
