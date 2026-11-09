# Telegram Mini App

The same web build ([web-build.md](web-build.md)) runs inside Telegram's WebView as a Mini App. This page: what the page shell does, how to
register the Mini App in @BotFather (steps for a person), how to test it, and the limits. Status: the shell logic ran end to end in the
built-in browser against a local stub of Telegram's script and once against Telegram's real `telegram-web-app.js` with fake launch parameters.
**It has never run inside a real Telegram client** (that needs a publicly reachable https URL, decided separately).

## What the code does

* **`clientGodot/web/telegram_shell.html`** is a custom HTML shell for the Web export (`export_presets.cfg`: `html/custom_html_shell="res://web/telegram_shell.html"`).
  It is Godot 4.7.2's default shell (`godot.html` of the export template) plus one script block and three lines in the start-up code; the placeholders
  (`$GODOT_URL`, `$GODOT_CONFIG`, ...) are unchanged, so the export, the loader and the gzip serving of `tools/serve_web.py` work as before.
* **Outside Telegram nothing changes**: the block only decides "not Telegram" (no third-party script, no CSS class, no extra waiting).
* **Inside Telegram** (the URL hash has `tgWebAppData` / `tgWebAppVersion` / `tgWebAppPlatform`, or Telegram's `sessionStorage` entry, or
  `window.TelegramWebviewProxy`, or "Telegram" is in the user agent) it:
  * loads `https://telegram.org/js/telegram-web-app.js` dynamically, waits for it at most 4 s, and goes on without it when it fails;
    `window.__tg.inTelegram` is true only when the script reports a platform other than `unknown` (or, with the script missing, the hash says so);
  * calls `expand()`, `disableVerticalSwipes()` (Bot API 7.7: swiping down must not close the game), `setHeaderColor` / `setBackgroundColor` (6.1) and
    `setBottomBarColor` (7.10) with the parchment paper colour `#d9b774`, `requestFullscreen()` (8.0) on Android / iOS only (`?tgfullscreen=0|1`
    overrides), and `ready()` once the engine has started (or failed); each call only when the client's version has it, each in try/catch;
  * exposes **`window.__tg`** = `{inTelegram, platform, version, initData, initDataUnsafe, user, startParam}` for the automatic login ("Automatic login" below): the client sends `initData` to the server, which verifies Telegram's signature;
  * exposes **`window.__tgSafeArea`** = `{top, right, bottom, left}` in CSS px: Telegram's `safeAreaInset` + `contentSafeAreaInset` (what Telegram's own
    buttons or a device cut-out cover in fullscreen), at least `env(safe-area-inset-*)`. Kept current on `safeAreaChanged`, `contentSafeAreaChanged`,
    `viewportChanged`, `fullscreenChanged`, resize and rotation;
  * makes `window.innerHeight` at most Telegram's `viewportStableHeight` (a getter override, Telegram only; careful about recursion, Telegram's own getter
    reads `innerHeight`): the Godot canvas of the "adaptive" resize policy is as big as `innerWidth x innerHeight`, so it now fits the stable viewport;
  * adds class `tg` to `<html>`: `height:100%`, `overflow:hidden`, `touch-action:none`, `overscroll-behavior:none`, no text selection / callout,
    parchment background behind the canvas.
* **Godot side**: `TelegramEnv` (`src/logic/telegram_env.gd`, pure parsing tested in `tests/test_telegram_env.gd`) reads `window.__tg` / `window.__tgSafeArea`.
  `Config.parse_phone_layout` turns the **phone layout on by itself** in Telegram (an explicit `?phone=0` still wins). `GameHud` (phone layout only)
  insets its whole rectangle by the safe area converted to logical px (`offset_*` of the full-rect HUD Control, so the top bar, the status, the
  hotbar, the stick and the windows all stay out of Telegram's buttons and the notch / home indicator) and re-checks the insets twice a second,
  because Telegram reports a safe-area change after the viewport change that caused it. The login / character-selection screens are not inset.
* **`tools/serve_web.py`** serves `tools/telegram_web_app_stub.js` at `/__tg_stub/telegram-web-app.js` **only with `?tgstub=1`** (404 otherwise), and the
  shell asks for it only when the page URL has `?tgstub=1`. It is a test stand-in (fake initData, records every call in `window.__tgStubCalls`,
  `window.__tgStubEmit('viewportChanged', {viewportStableHeight: 400})`); it is never loaded by default and is no Telegram.

## Testing without Telegram (stub)

```
http://127.0.0.1:8082/?tgstub=1&tgstubh=500&tgstubsafe=0,0,34,0&tgstubcontent=56,0,0,0&server=http://127.0.0.1:5000&static=http://127.0.0.1:8082#tgWebAppData=query_id%3DAAtest&tgWebAppVersion=8.0&tgWebAppPlatform=android
```

`tgstubh` = stable height in CSS px, `tgstubsafe` / `tgstubcontent` = `top,right,bottom,left`. The game server must accept the page origin (CORS, see web-build.md).
Without `tgstub` the same hash makes the shell load the real `telegram-web-app.js` from telegram.org (works in any browser, `platform` comes from the hash).

## Registering the Mini App (steps for a person, in Telegram)

You need a **publicly reachable https URL with a certificate from a public CA**: Telegram's clients refuse self-signed certificates for Mini Apps,
so the LAN setup of web-build.md ("A phone needs https") does not work here. (From memory, not verified: Telegram's **test environment**, a separate
account on Telegram's test servers with its own @BotFather, is documented as accepting plain http and IP addresses for Mini Apps; the usual way to
reach it is the client's hidden "log in to another account" test-server option, and it is a separate set of bots and accounts.) The page is served from the
static host (`tools/serve_web.py`); the game server needs a second https address (or the same host with a reverse proxy): the page talks to it with
`fetch` and `wss://`, and the server must list the page origin in `WEBRPG_CORS_ORIGINS` (for example `https://pages.example.com`).

1. Open **@BotFather**, send `/newbot`, pick a name and a username ending in `bot`. Keep the token to yourself (the game does not need it yet).
2. Send `/newapp`, choose your bot, then answer: title, description, a 640x360 photo (it is required), a demo GIF (send `/empty` to skip), and the
   **Web App URL**:
   `https://<page-host>/?server=https://<game-server-host>&static=https://<page-host>` (`&phone=1` is not needed: the layout is forced inside Telegram).
   Then the **short name** (it makes the direct link `https://t.me/<bot_username>/<short_name>`).
   (Whether Telegram keeps a query string in the registered URL is believed but not verified; if the parameters are lost the page falls back to the release
   defaults, `darxeagle.com`. Telegram appends its own launch parameters after `#`, which never collides with `?`.)
3. Or, for a menu button next to the message field: `/mybots` -> your bot -> **Bot Settings** -> **Menu Button** -> **Configure menu button**, send the same URL,
   then the button's title. (The same menu also has **Configure Mini App** for a profile-level "Main Mini App", Bot API 8.0.)
4. Open the bot in Telegram, tap the menu button, or open `https://t.me/<bot_username>/<short_name>` on the phone. Changing the URL later: `/myapps` ->
   your app -> **Edit Web App URL** (or the menu button setting again).

What to look at on the first run: the game loads (about 17 MB gzipped on the first start) and reaches the login screen; Telegram's loading bar disappears (`ready()`);
the header and the strip below the canvas are parchment coloured; no swipe down closes the app; on Android / iOS it goes fullscreen and the HUD (top bar,
hotbar) stays clear of Telegram's close / menu buttons and the notch; the phone layout is on; rotate the phone and see the layout follow.
To inspect the page: Android, enable WebView debugging in Telegram's hidden Debug settings and open `chrome://inspect` on a computer; iOS, Settings -> Advanced ->
Experimental -> webview inspection (Safari's Develop menu); Telegram Desktop, Settings -> Advanced -> Experimental -> webview inspection, right click -> Inspect
(all from memory, names move between versions).

## Keyboard (soft-keyboard bridge)

**Bug and cause** (a phone in Telegram showed no keyboard for the login or the character name): a LineEdit in a Godot web export does not open the phone's keyboard
on its own. (1) The export has Godot's web virtual keyboard off (`html/experimental_virtual_keyboard=false`), and (2) even when on, iOS WebKit and Telegram's WebView
open the keyboard only for an `<input>` focused **synchronously inside the tap's own touch/click handler**, while Godot reads the tap a frame later. (3) Godot's own
text helper makes it worse: while a LineEdit has focus the engine shows a hidden `<div class="ime">` and calls its `focus()` every 100 ms (no gesture, no keyboard),
and calls `canvas.focus()` when it lets go, which also steals focus from any real input.

**Modes** (every touch browser, not only Telegram, because nothing else opens the keyboard; `?kb=live|bar|bridge|native`, default `live` on touch). Android needs a genuine tap on a REAL
`<input>` for the soft keyboard; a `focus()` from script is not reliable, which is why the older modes failed or needed a second tap:
* **`live` (default)**: one transparent real `<input>` (`<textarea>` for TextEdit) already lies under the finger, exactly over every published, visible, editable and **topmost** Godot field
  (`opacity:0.01`, 16 px font, `type=password` for a secret field, `z-index` below the bar and the debug text, repositioned on every published change, on resize and on rotation). The first tap lands
  natively on it: the browser focuses it and opens the keyboard. Then: focus -> `__wti.onFocus` -> `grab_focus` on the control; typing -> `onText` -> text and caret live in the Godot control
  (Godot draws it, masks the password itself); Enter -> `text_submitted`, the keyboard closes; blur / Back button (Telegram BackButton) -> `release_focus`; moving to another field keeps the
  keyboard. While a field is edited the canvas height is frozen. Fallback to the bar (below): if the input did not get focus within 150 ms of a tap, or the field being edited is tapped again
  while the viewport did not shrink (no keyboard detected). The Godot side publishes only fields that are really on top (`WebTextFields.topmost_control`, a tree walk by draw order, canvas layer and mouse
  filter, every 6 frames), so a modal's backdrop hides the fields under it. Engine focus grabs (`ime` div, `canvas.focus()`) are ignored for the whole session in this mode: with the `ime` div
  focused (it is, whenever a LineEdit has focus) the browser aborts a tap's native focus change, because its blur handler calls `canvas.focus()`. A drag that starts on a field is taken by the input
  (no camera drag from a field), which only matters for the chat field in the game HUD.
* `bar`: the visible text bar below. `bridge`: the first overlay version, `native`: off. The common parts:
* **Mode `bar`**: a tap (`touchend` / `click`) inside a field's box (6 px slack) shows a **visible text bar** fixed at the top of the page (below Telegram's
  safe-area top): a label, a real `<input>` (18 px font so iOS does not zoom, 48 px tall, `type=password` plus a Show/Hide button for a secret field, autocomplete / capitalize / correct /
  spellcheck off, `user-select:text`, `touch-action:auto`), **OK** and **Cancel**. `focus()` + `click()` are also called in the tap handler (the keyboard opens at once where that works);
  if it did not, the user taps the visible input once and a genuine touch always opens it. Typing updates the Godot control live (`__wti.onText` -> `WebTextFields.apply_text`: text cut
  to max length, `text_changed`); OK or Enter calls `text_submitted` and closes; Cancel restores the text; a tap on the canvas outside the fields keeps the text and closes. The bar is a
  `position:fixed` child of `<body>` (z-index above everything, no transformed or clipped ancestor); its events never reach the canvas or the tap detector; the canvas alone has
  `touch-action:none` / `user-select:none` (class `wti` / `tg` in the shell's CSS; they used to be on `html`/`body`, which also blocks inputs).
* **Android specifics** (Telegram for Android = a Chromium WebView): the tap handler calls `focus({preventScroll:true})` + `click()` (the user activation is live there; the debug
  overlay prints `navigator.userActivation` at each tap) and focuses again on the next animation frame and after 0 / 120 ms if `document.activeElement` is not the input (some WebViews need a second
  focus after the DOM insert); the inputs carry `inputmode=text`, `enterkeyhint=done`; the bar follows `visualViewport` (`offsetTop`, resize / scroll) so it stays above the keyboard while the canvas
  height is frozen; Telegram's **BackButton** (Bot API 6.1) is shown while the bar is open and closes it (Cancel: the text is restored) instead of the Android Back key closing the Mini App
  (closing confirmation is not used); `?kbpw=css` shows a password as a text input masked with `-webkit-text-security` if `type=password` misbehaves with an IME.
* Mode `native` (`?kb=native`) switches all of this off (Godot's own behaviour). `?kb=bar` / `?kb=bridge` force a mode on a desktop browser (tests).
* While a field is edited `window.innerHeight` is **frozen** (the keyboard shrinking the viewport, or Telegram's `viewportChanged`, does not resize the canvas) and is released after
  (plus a `resize` event and `scrollTo(0,0)`); Godot's own focus grabs are ignored in that time: the hidden `<div class="ime">` that the engine focuses every 100 ms while a LineEdit
  has focus, and every `canvas.focus()`.
* **Debug overlay** `?kbdebug=1` (also switched on by `?fps=1`): a small text block at the bottom with the shell version, the html's last-modified time (= the export time) and the
  pck size, bridge on/off and mode with `maxTouchPoints`, the user agent, Telegram's platform / version / fullscreen, the number of published fields and the last one, which field is
  edited, the number of live inputs and the last tap result (`native focus ok` / `FAILED -> bar` / second tap), `document.activeElement`, the input event count, `visualViewport` height / offset, `innerHeight`, the canvas size, and the last 5 events (touchstart / touchend / click with
  coordinates and HIT or miss, `focus()` calls, bar input focus / blur, close reason). A screenshot of it tells where a phone stops.
* Verified in the built-in browser (mobile preset, stub page, `?kbdebug=1`): a tap on the character-name field showed the bar with the label "Character Name", the typed text appeared in
  the real input and live in the Godot field, Cancel restored the text, Enter submitted (the game answered "Enter a name" for the empty field) and closed the bar; the older overlay
  mode also passed, and shrinking the window while focused left the canvas size alone (restored after blur). **Not verified: a real soft keyboard** (iOS Safari /
  Telegram iOS / Telegram Android); the points to test there: the keyboard opens on the first tap, the password field is masked, typing and backspace reach the game, Enter submits, the
  keyboard closes on a tap outside, and the field is still visible above the keyboard (the layout does not move, so a field in the lower half of a landscape phone can end up under it).

## Automatic login

Inside a Mini App the game skips the email / password screen and logs the player in as the Telegram user. One Telegram user = one persistent account.

**Flow** (`App._start_telegram`, web builds only; a desktop build or a plain browser never has `initData`, so nothing changes there):
1. `window.__tg.initData` (the raw signed string Telegram hands the page) is non-empty and `?tglogin=0` is not set. The login screen shows only the status line
   "Telegram login..." (`LoginScreen.open_status`).
2. `AuthClient.login_telegram(initData)` posts it to `POST /api/auth/telegram`. The answer is the same shape as the guest login's (`accessToken`, `sessionId`,
   `isGuest: false`, `serverTime`), saved in `user://auth.cfg` the same way plus a `telegram_id` marker; **the `initData` itself is never stored or logged**.
   A fresh session is made on every start, so a stored session of a guest or of another Telegram user is replaced (the account of the Telegram user comes from
   the server, not from what is stored).
3. The normal path continues: socket auth, character list. A new Telegram account has no character, so the create dialog opens with the first name as the suggestion
   (`TelegramEnv.suggested_character_name`: letters, digits, underscore, 3..16, else the username, else empty). A Telegram session has no Logout button.
4. On failure (503 not configured, 401 forged / expired data, server unreachable) the normal login screen shows with a short message; email and guest still work.

**Endpoint** `POST /api/auth/telegram`, body `{ "initData": "<Telegram.WebApp.initData>" }` (`AuthController.Telegram`, `TelegramLoginService`, `TelegramInitData`):
* The signature is checked as Telegram documents it: fields except `hash` sorted by key as `key=value` joined with `\n`; `secret = HMAC_SHA256("WebAppData", botToken)`;
  `hash = hex(HMAC_SHA256(secret, thatString))`, compared in constant time. `signature` (the third-party Ed25519 field) is part of the signed text like any other field
  and is not checked separately. `auth_date` must be at most `Telegram:MaxAgeSeconds` old (default 86400) and at most 60 s in the future; `user` must be JSON with a numeric `id`.
* Answers: 200 `AuthResult` | 400 `{error:"init_data_required"}` | 401 `{error:"invalid_init_data"}` or `{error:"init_data_expired"}` | 429 `{error:"too_many_requests"}`
  (30 attempts a minute per connection IP, in memory; forwarded headers are not trusted) | 503 `{error:"telegram_login_not_configured"}` (no bot token). Every answer has a `message` too.
* Accounts: `Accounts.TelegramId` (bigint, nullable, unique index) and `TelegramUsername` (migration `AddAccountTelegram`, additive). First login creates the account
  (`tg-<id>@telegram.local`, a random never-checked password, not a guest, no character); later logins find it by id and refresh the username.

**Configuring the bot token on a machine** (a person does this; never commit it, never paste it into a chat or a log):
```
cd server/src
dotnet user-secrets set "Telegram:BotToken" "<token from @BotFather>"
```
(or the environment variable `Telegram__BotToken` / `WEBRPG_TELEGRAM_BOT_TOKEN`; the environment wins over user-secrets). Restart the server. Without a token the server logs one
warning at start ("Telegram login is disabled ...") and the endpoint answers 503. The token must belong to the bot whose Mini App opens the page: initData is signed per bot.
Optional `Telegram:MaxAgeSeconds` (appsettings or environment `Telegram__MaxAgeSeconds`).

**Database**: the server does not apply migrations by itself. Before the first Telegram login against a database run once, from `server/src`: `dotnet ef database update`
(additive: two nullable columns and an index on `Accounts`; existing rows are untouched).

**Privacy and limits**
* The server stores the Telegram user id and @username only (no name, photo, language, phone). The `initData` and its hash are never logged or stored; the log line for a refusal carries a reason code only.
* initData lives in the page's URL and memory only while the Mini App is open; the server accepts it for 24 hours after Telegram signed it (a stolen fresh string can log in as that user for that time).
* No linking of a Telegram account with an email / guest account (a guest made in a plain browser stays a separate account); no logout inside Telegram. A dropped connection first retries the stored session; when
  that fails for good (a restarted server forgets sessions) the page's initData is sent again (it is refused once it is older than 24 hours: then the login screen shows).
* Never ran inside a real Telegram client or with the real bot token (see Status above).

**Testing without Telegram**: serve the stub with a made-up token and start a scratch server with the same token (and its own database, `ConnectionStrings__DefaultConnection`):
```
Telegram__BotToken=123456:TEST-not-a-real-bot-token   (scratch server, WEBRPG_URLS=http://127.0.0.1:5201)
http://127.0.0.1:8082/?tgstub=1&tgtoken=123456:TEST-not-a-real-bot-token&server=http://127.0.0.1:5201&static=http://127.0.0.1:8082
```
The stub (`tools/telegram_web_app_stub.js`) signs a fresh `initData` for user 999000111 "Tester" in plain JavaScript (`?tgstubuser=`, `?tgstubname=`, `?tgstubage=<seconds>`, `?tgstubtamper=1`
for the negative cases). `?tglogin=0` turns the automatic login off.

## Security

**A public tunnel / deployment exposes the development server and the dev database to anyone who has the URL**: guest registration, account creation and the
whole game API are open, and the dev DB volume is shared with the other checkouts. Use a throwaway tunnel, share the link only with testers, stop it afterwards, and
do not point a public page at a database with data you care about. The server verifies `initData` only in `POST /api/auth/telegram` (below); `window.__tg.user`
in the page is unverified, so never build anything (admin rights, purchases) on it: the verified Telegram id lives on the server's account (`Accounts.TelegramId`).

## Known limits

* Automatic login exists (below) but has never run inside a real Telegram client or against the real bot token; no linking of a Telegram account with an email account.
* Swipe down is disabled (7.7+, older clients still close on a swipe), and no closing confirmation is requested. The Telegram back button is not used.
* Keyboard: see "Keyboard" above. Real soft keyboards (iOS vs Android differences) are untested: the desktop browser cannot show one.
* Orientation is not locked (`lockOrientation` unused); the landscape phone layout is cramped (web-build.md "Phone layout").
* Fullscreen needs Bot API 8.0 and is requested on Android / iOS only; the safe-area inset covers the HUD but the map still draws under Telegram's buttons.
* The login / character screens ignore the safe area. Audio starts only after a first tap (browser rule). `user://` (the stored login) lives in IndexedDB in the
  Telegram WebView; whether it survives closing the Mini App on iOS is unknown.
* The Mini App page is an ordinary web page: every limit of web-build.md (no threads, size, performance unmeasured on a phone) applies.
