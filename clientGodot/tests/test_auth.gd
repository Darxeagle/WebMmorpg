extends TestCase
## Token storage and the guest-claim fields AuthClient attaches to login/register (port of AuthController.test.js).

const TEST_PATH := "user://test_auth_tokens.cfg"

var auth: AuthClient


func before_each() -> void:
	auth = AuthClient.new()
	auth.storage_path = TEST_PATH
	auth.logout()


func after_each() -> void:
	DirAccess.remove_absolute(ProjectSettings.globalize_path(TEST_PATH))
	auth.free()


func test_nothing_stored_means_no_session() -> void:
	assert_false(auth.has_session())
	assert_eq(auth.get_access_token(), "")
	assert_eq(auth.get_session_id(), "")
	assert_false(auth.is_guest())
	assert_eq(auth.guest_claim_fields(), {})


func test_save_and_load_a_camel_case_session() -> void:
	auth.save_tokens({"accessToken": "tok", "sessionId": "sid", "isGuest": false})
	assert_true(auth.has_session())
	assert_eq(auth.get_access_token(), "tok")
	assert_eq(auth.get_session_id(), "sid")
	assert_false(auth.is_guest())


func test_pascal_case_responses_are_read_too() -> void:
	# ASP.NET's casing isn't certain: AccessToken/SessionId/IsGuest must work like their camelCase twins.
	auth.save_tokens({"AccessToken": "tok2", "SessionId": "sid2", "IsGuest": true})
	assert_eq(auth.get_access_token(), "tok2")
	assert_eq(auth.get_session_id(), "sid2")
	assert_true(auth.is_guest())


func test_is_guest_is_a_real_bool_when_absent() -> void:
	auth.save_tokens({"accessToken": "t", "sessionId": "s"})
	assert_eq(typeof(auth.is_guest()), TYPE_BOOL)
	assert_false(auth.is_guest())


func test_a_guest_session_attaches_its_tokens_as_a_claim() -> void:
	auth.save_tokens({"accessToken": "guest-tok", "sessionId": "guest-sid", "isGuest": true})
	assert_eq(auth.guest_claim_fields(), {"guestAccessToken": "guest-tok", "guestSessionId": "guest-sid"})


func test_a_normal_session_attaches_no_claim() -> void:
	auth.save_tokens({"accessToken": "t", "sessionId": "s", "isGuest": false})
	assert_eq(auth.guest_claim_fields(), {})


func test_logout_forgets_the_session() -> void:
	auth.save_tokens({"accessToken": "t", "sessionId": "s"})
	auth.logout()
	assert_false(auth.has_session())
	assert_eq(auth.load_tokens(), {})


func test_a_telegram_session_is_marked_and_a_normal_one_is_not() -> void:
	auth.save_tokens({"accessToken": "t", "sessionId": "s"}, "999000111")
	assert_true(auth.is_telegram())
	assert_false(auth.is_guest())
	assert_eq(auth.guest_claim_fields(), {}, "a Telegram session never claims anything")
	auth.save_tokens({"accessToken": "t2", "sessionId": "s2"})
	assert_false(auth.is_telegram(), "the next save replaces the marker")
	auth.save_tokens({"accessToken": "g", "sessionId": "gs", "isGuest": true})
	assert_false(auth.is_telegram())


func test_saving_replaces_the_previous_session() -> void:
	auth.save_tokens({"accessToken": "old", "sessionId": "old-sid", "isGuest": true})
	auth.save_tokens({"accessToken": "new", "sessionId": "new-sid", "isGuest": false})
	assert_eq(auth.get_access_token(), "new")
	assert_false(auth.is_guest())
	assert_eq(auth.guest_claim_fields(), {})
