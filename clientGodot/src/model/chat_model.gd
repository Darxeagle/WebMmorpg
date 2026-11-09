class_name ChatModel
extends RefCounted
## Proximity chat history (ChatReceived).

signal message_added(msg: Dictionary)
signal cleared

## Capped so a long session doesn't grow this forever.
const MAX_MESSAGES := 200

## Each: { senderId, senderName, text }
var messages: Array = []


func add_message(msg: Dictionary) -> void:
	messages.append(msg)
	if messages.size() > MAX_MESSAGES:
		messages.pop_front()
	message_added.emit(msg)


func clear() -> void:
	messages.clear()
	cleared.emit()
