extends TestCase
## The App's screen flow around a connection the server took away (SessionReplaced). Uses the real main scene on a session
## with no stored login, so nothing touches the network.

var app: App


func before_each() -> void:
	app = load("res://src/app/main.tscn").instantiate()
	root.add_child(app)
	# The deferred _start looks for a stored login on the next idle frame: point it at nothing first.
	app.session.auth.storage_path = "user://test_app_flow_no_login.cfg"
	await root.get_tree().process_frame
	await root.get_tree().process_frame


func after_each() -> void:
	app.queue_free()
	await root.get_tree().process_frame


func test_a_replaced_session_returns_to_the_login_screen_with_a_message_and_nobody_reconnects() -> void:
	# In the world, as if a reconnect-worthy session had been established.
	app.session.state.begin_session(1)
	app._in_game = true
	app._was_connected = true
	app.login_screen.hide()
	app.session.session_replaced.emit()
	assert_true(app.login_screen.visible, "back to the login screen")
	assert_true((app.login_screen.get_node("%Error") as Label).text.contains("another place"), "with the reason")
	assert_false(app._in_game)
	assert_false(app._was_connected)
	# The server closes the socket right after the packet: to the client an unexpected close, which would normally start
	# the reconnect loop - and take the character straight back from the newer login.
	app.session._on_net_closed(false)
	assert_false(app._reconnecting, "no reconnect")
	assert_false(app.conn_banner.visible)
	assert_true(app.login_screen.visible)
