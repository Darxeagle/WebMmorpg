# AUTH API

Signing key: access tokens are signed with `Jwt:Secret` from configuration (`dotnet user-secrets set Jwt:Secret <value>` in server/src, or env `Jwt__Secret`).
Outside the Development environment the server refuses to start when it is missing, shorter than 32 characters or still the repo's public placeholder
(`CHANGE_THIS...` in `appsettings.json`; `JwtService.ReadSecret`). `dotnet run` uses `Properties/launchSettings.json` (Development, with the dev key in
`appsettings.Development.json`); the Docker image and any other start are Production and need a real key.

Endpoints:

POST /api/auth/register
- body: { "email": "user@example.com", "password": "pass" }
- responses:
  - 200 { message: "registered" }
  - 400 { message: "email and password are required" }
  - 409 { message: "email already registered" }

POST /api/auth/login
- body: { "email": "user@example.com", "password": "pass" }
- responses:
  - 200 { success:true, accessToken, refreshToken, sessionId, serverTime }
  - 401 { message: "invalid credentials" }

POST /api/auth/refresh
- body: { "refreshToken": "..." }
- responses:
  - 200 { success:true, accessToken, refreshToken, sessionId, serverTime }
  - 401 { message: "invalid refresh token" }

POST /api/auth/telegram  (Telegram Mini App login; details in clientGodot/docs/telegram-mini-app.md "Automatic login")
- body: { "initData": "<raw Telegram.WebApp.initData string>" }
- the signature is verified with the bot token from configuration (`Telegram:BotToken`: `dotnet user-secrets set` in server/src, or env `Telegram__BotToken`);
  never put the token in a repo file. The Telegram user maps to one account by `Accounts.TelegramId` (created on first login, no character).
- responses:
  - 200 { success:true, accessToken, sessionId, serverTime, isGuest:false }  (same shape as /guest)
  - 400 { error:"init_data_required" } | 401 { error:"invalid_init_data" | "init_data_expired" } | 429 { error:"too_many_requests" }
  - 503 { error:"telegram_login_not_configured" }  (no bot token configured)
- needs the `AddAccountTelegram` migration applied (`dotnet ef database update` from server/src).

Examples (curl):

Register:
  curl -X POST http://localhost:5000/api/auth/register -H "Content-Type: application/json" -d '{"email":"test@example.com","password":"password123"}'

Login:
  curl -X POST http://localhost:5000/api/auth/login -H "Content-Type: application/json" -d '{"email":"test@example.com","password":"password123"}'

Refresh:
  curl -X POST http://localhost:5000/api/auth/refresh -H "Content-Type: application/json" -d '{"refreshToken":"<refresh>"}'
