class_name FakeNet
extends NetworkClient
## A NetworkClient that records outgoing packets instead of touching a socket, for command/controller tests.
##
## `sent` holds the packets that went out. With `accept = false` the socket is open but every send is refused (what a dying
## connection looks like to a command); with `open = false` the socket is closed (commands are no-ops, `is_open()` says so,
## like the real client). `attempts` records the type of EVERY send tried, accepted or not, in order.

var sent: Array = []
var attempts: Array = []
var accept := true
var open := true


func is_open() -> bool:
	return open


func send(obj: Dictionary) -> bool:
	attempts.append(obj["type"])
	if not accept or not open:
		return false
	sent.append(obj)
	return true


func last() -> Dictionary:
	return sent[sent.size() - 1] if not sent.is_empty() else {}


func types() -> Array:
	return sent.map(func(p): return p["type"])
