# Client authentication

How the Godot client (`clientGodot/`) registers/logs in and performs the WebSocket handshake. (This page used to
describe the browser client's `AuthController.js`; that client was removed.)

Files:
- `clientGodot/src/net/auth_client.gd` — REST calls to `/api/auth/*` (register, login, guest, logout) and token storage in
  `user://auth.cfg`. login/register attach the stored guest session's tokens as a claim when the current session is a guest's.
- `clientGodot/src/net/network_client.gd` — the `/ws` connection; sends `Ping` every 3 s after a successful `AuthResult`.
- `clientGodot/src/app/session.gd` + `app.gd` — the lobby flow: Auth -> RequestCharacterList -> Create/SelectCharacter -> Spawned,
  and the guest-account claim ("merged" / "switched") handling.
- `clientGodot/ui/screens/login_screen.tscn`, `ui/hud/account_link_dialog.tscn` — the forms.

How it works:
- User registers via POST /api/auth/register, logs in via POST /api/auth/login, or plays as a guest via POST /api/auth/guest.
- Inside a Telegram Mini App (web build) the client logs in by itself via POST /api/auth/telegram with the page's `initData`
  (`AuthClient.login_telegram`, `App._start_telegram`; see clientGodot/docs/telegram-mini-app.md "Automatic login"); `?tglogin=0` disables it.
- The response carries `accessToken` and `sessionId` (and `isGuest`); the client saves them and opens the WebSocket to /ws.
- After the socket opens the client sends `{ type: 'Auth', payload: { accessToken, sessionId } }`.
- The server validates and answers `AuthResult` (contains `serverTime`); the client derives its server-clock offset from it
  and from every later `Pong`.

Notes:
- The itch.io OAuth popup flow of the old browser client is not implemented in the Godot client.
- For production use HTTPS/WSS and add token expiration handling (refresh) on the client.
