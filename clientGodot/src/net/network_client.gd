class_name NetworkClient
extends Node
## The /ws connection: a WebSocketPeer wrapper that polls itself, parses the JSON envelope
## { type, seqAck?, serverTime, payload } and emits it. Port of NetworkController.js.
##
## Godot has no promise/throwing socket API, so send() returns false instead of throwing "ws not open"; callers that
## the web client wrapped in try/catch simply ignore the result.

signal connected
signal message_received(msg: Dictionary)
## `intentional` is true for a deliberate disconnect_from_server() (logout, character switch, reconnect-before-retry),
## so the owner only auto-reconnects after an unexpected drop (network blip, server-side kick).
signal closed(intentional: bool)

const PING_INTERVAL_SEC := 3.0
## SkillCatalog/BuffCatalog are big single frames; the default 64 KiB inbound buffer is too tight for them.
const INBOUND_BUFFER_BYTES := 1 << 20

var url: String = ""

var _socket: WebSocketPeer = null
var _was_open := false
var _intentional_close := false
var _pinging := false
var _ping_timer := 0.0


func _ready() -> void:
	set_process(false)


func is_open() -> bool:
	return _socket != null and _socket.get_ready_state() == WebSocketPeer.STATE_OPEN


func connect_to_server(p_url: String = "") -> Error:
	if p_url != "":
		url = p_url
	elif url == "":
		url = Config.ws_url
	_reset_socket()
	_intentional_close = false
	_was_open = false

	_socket = WebSocketPeer.new()
	_socket.inbound_buffer_size = INBOUND_BUFFER_BYTES
	_socket.max_queued_packets = 4096
	var err := _socket.connect_to_url(url)
	if err != OK:
		push_warning("NetworkClient: connect_to_url(%s) failed: %s" % [url, error_string(err)])
		_socket = null
		# Surface it like a refused connection would: the owner's reconnect logic handles both the same way.
		call_deferred("_emit_closed", false)
		return err
	set_process(true)
	return OK


## Deliberate disconnect: marks the close as intentional so the owner doesn't treat it as a dropped session.
func disconnect_from_server() -> void:
	_intentional_close = true
	_stop_ping()
	if _socket != null:
		_socket.close(1000, "client closing")
		# Let _process observe STATE_CLOSED and emit `closed` exactly once (it also drains the close handshake).


## Test hook: drops the connection the way a network blip would (NOT marked intentional), so the owner's
## auto-reconnect path runs. Used by tools/e2e.gd against servers that have no kick endpoint.
func simulate_drop() -> void:
	if _socket != null:
		_socket.close(4000, "simulated drop")


func send(obj: Dictionary) -> bool:
	if not is_open():
		return false
	if Config.trace_net and String(obj.get("type", "")) != "Ping":
		print("[net] -> %s %s" % [obj.get("type", "?"), JSON.stringify(obj.get("payload", ""))])
	return _socket.send_text(JSON.stringify(obj)) == OK


# --- lobby/account packets ----------------------------------------------------------------------------------

func auth_over_ws(access_token: String, session_id: String) -> bool:
	return send({"type": "Auth", "payload": {"accessToken": access_token, "sessionId": session_id}})


func request_character_list() -> bool:
	return send({"type": "RequestCharacterList"})


func create_character(character_name: String) -> bool:
	return send({"type": "CreateCharacter", "payload": {"name": character_name}})


func select_character(character_id: int) -> bool:
	return send({"type": "SelectCharacter", "payload": {"characterId": character_id}})


# --- internals ----------------------------------------------------------------------------------------------

func _process(delta: float) -> void:
	if _socket == null:
		set_process(false)
		return
	_socket.poll()
	match _socket.get_ready_state():
		WebSocketPeer.STATE_OPEN:
			if not _was_open:
				_was_open = true
				connected.emit()
			while _socket != null and _socket.get_available_packet_count() > 0:
				_handle_packet(_socket.get_packet())
			if _pinging and _socket != null:
				_ping_timer += delta
				if _ping_timer >= PING_INTERVAL_SEC:
					_ping_timer = 0.0
					send({"type": "Ping", "clientTime": int(Clock.now_ms())})
		WebSocketPeer.STATE_CLOSED:
			var code := _socket.get_close_code()
			print("NetworkClient: closed (code=%d, intentional=%s)" % [code, _intentional_close])
			_socket = null
			_stop_ping()
			set_process(false)
			_emit_closed(_intentional_close)


func _handle_packet(packet: PackedByteArray) -> void:
	var parsed: Variant = JSON.parse_string(packet.get_string_from_utf8())
	if not parsed is Dictionary:
		return
	var msg: Dictionary = parsed
	var type := String(msg.get("type", ""))
	if Config.trace_net and type != "Pong":
		print("[net] <- %s" % type)
	if type == "Pong" and msg.has("serverTime"):
		Clock.sync_to_server(float(msg["serverTime"]))
	# Start pinging only after a successful auth, like the web client.
	if type == "AuthResult" and bool(msg.get("success", false)):
		if msg.has("serverTime"):
			Clock.sync_to_server(float(msg["serverTime"]))
		_start_ping()
	message_received.emit(msg)


func _start_ping() -> void:
	_pinging = true
	_ping_timer = 0.0


func _stop_ping() -> void:
	_pinging = false


func _emit_closed(intentional: bool) -> void:
	closed.emit(intentional)


func _reset_socket() -> void:
	if _socket != null:
		_socket.close()
		_socket = null
	_stop_ping()
