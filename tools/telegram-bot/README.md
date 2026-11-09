# Telegram bot

The bot of the game (stage 4 of `.claude/design/product/ROADMAP.md`; brief: `.claude/design/telegram-bot/BRIEF.md`).
Plain Node (>= 20), **no dependencies**, no build step. Every text it says or sets comes from
`shared/bot/texts.json` by field (the Game Designer owns it); nothing is worded in the code.

| File | What it does |
|---|---|
| `bot.mjs` | the service: `/start` (welcome + Play button), `/play` (Play button), `/help` (help + Play button), `/notify` (turns the messages about the hero back on). Private chats only (Telegram allows `web_app` buttons only there); anything else is ignored. Long polling, so no public address is needed. It also reports to the game server what only the bot sees: a Start (any private command message), and a block / unblock (`my_chat_member`), and runs the nudge (`engagement.mjs`). |
| `engagement.mjs` | the nudge and the story / event messages (bot engagement rounds 2 and 3): renders the messages the game server says are due (text group and variant, slots, keyboard), sends them through a paced queue, answers the taps on their buttons and `/notify`, and reports every outcome. Since round 4 it also runs the name choice of "create for me" (below). The pure parts (`renderMessage`, `renderReply`, `renderNameChoice`, `actionFor`, `clampPollSeconds`) are unit-tested. The kinds it sends: `nudge`, `story`, `killed`, `levelUp`, `stopped`, `found`. |
| `engagementData.mjs` | loads and validates the engagement data folder (`messages.json`, `rules.json`, `names.json`: the Game Designer's); the bot refuses to send anything when it is invalid. Also a command line check: `node engagementData.mjs [dir]`. |
| `serverApi.mjs` | the client of the game server's `/internal/bot` API (`postStarted`, `postBlocked`, `getStats`, `getDue`, `postSent`, `postNameOptions`, `postCreateHero`, `postMute`), secret in the `X-Bot-Secret` header; its errors never contain the secret, the URL or the query. |
| `probe.mjs` | the "point 0" check: sends ONE fixed neutral message (no buttons) to one Telegram id. Dry run by default. |
| `stats.mjs` | the owner's daily numbers from the game server (who could not be reached, who became reachable), as a table or JSON. Read-only. |
| `apply.mjs` | sets the bot profile through the Bot API from the text pack: name, short description, description, commands, menu button. Dry run by default. |
| `texts.mjs` | loads `texts.json` and checks every Telegram limit (plus the brief's rules: no "Lineage", only supported HTML). Both programs refuse invalid texts. |
| `config.mjs`, `telegram.mjs` | token / secret / URL configuration; a tiny Bot API client whose errors never contain the token. `netError.mjs` is the one place that turns a failed fetch into a URL-free reason (both clients use it); `common.mjs` holds what the modules share: `parseCommand`, `privateCommand` (the one guard for "a human's command in a private chat"), `isPositiveId`, `createKeyedQueue` (one person at a time) and `sleep`. |
| `test/` | `node --test` in this folder: the checks, the replies, the whole service, the apply / probe calls against a local fake Telegram, and the server reports and `stats.mjs` against a stub game server. Nothing reaches the real Telegram or a real game server. |

## Safety

* **Nothing is sent to Telegram unless the owner says so.** `apply.mjs` and `probe.mjs` without `--send` are dry runs: fully offline, they do not even read the token.
  Starting `bot.mjs` talks to Telegram (it needs the token), so it is the owner's go too. `stats.mjs` never talks to Telegram and never reads the token.
* The token comes only from configuration: `dotnet user-secrets` of `server/src` (`Telegram:BotToken`, the key the game server uses) or the environment variable
  `Telegram__BotToken` / `WEBRPG_TELEGRAM_BOT_TOKEN`. It is never printed, logged or written.
* Run **one** instance per token: two pollers fight over the updates (Telegram answers 409; the bot logs it and retries). A webhook set on the bot blocks polling for the same reason; nothing here sets one.

## Commands

```bash
node tools/telegram-bot/apply.mjs               # dry run: limits check + the calls it would make
node tools/telegram-bot/apply.mjs --botfather   # offline: the texts to paste into BotFather (Mini App, pictures, ...)
node tools/telegram-bot/apply.mjs --send        # REAL: applies the profile (owner's go), then reads every field back
node tools/telegram-bot/bot.mjs                 # the bot service (owner's go)
node tools/telegram-bot/probe.mjs 123456789     # dry run: prints what it would send, offline, no token read
node tools/telegram-bot/probe.mjs 123456789 --send   # REAL: one test message to that Telegram id (owner's go); prints only `ok` or `error <code> <description>`
node tools/telegram-bot/stats.mjs               # the daily numbers, last 14 days, from the game server on localhost:5000
node tools/telegram-bot/stats.mjs --server http://localhost:5099 --days 30   # another server, another span (1..90)
node tools/telegram-bot/stats.mjs --json        # the server's raw JSON instead of the table
cd tools/telegram-bot && node --test            # the tests
```

Settings (environment variables, all optional): `WEBRPG_MINIAPP_URL` (default `https://webrpg.darxeagle.com/play/`, the URL the owner registered in BotFather),
`WEBRPG_BOT_TEXTS` (another text pack file), `TELEGRAM_API_BASE` (a stand-in for `api.telegram.org`, used by the tests),
`WEBRPG_SERVER_URL` (the game server, default `http://localhost:5000`; in the release stack `http://server:5000`),
`WEBRPG_ENGAGEMENT_DATA` (the engagement data folder, default `shared/bot/engagement` under the repository root).

## Talking to the game server (bot engagement)

The bot tells the game server what only it can see; the server keeps all state (`.claude/design/bot-engagement/DECISIONS.md`, D4 and D7).

* **Secret:** `Bot:InternalSecret` (at least 32 characters), the same value on both sides: `dotnet user-secrets` of `server/src` (the key the server reads; the bot and `stats.mjs`
  read it from there on the dev PC) or the environment variable `Bot__InternalSecret` (the release containers get it from `release/publish.ps1`). It is sent only in the
  `X-Bot-Secret` header and is never printed or logged. Without it the bot still answers everyone and logs one line saying that nothing is reported.
* **Reports:** a private command message (`/start`, `/play`, `/help`, `/notify`: a message the person sent opens the chat) becomes `started` (the person's id and username), `my_chat_member` `kicked` / `member` in a private chat becomes `blocked` true / false.
  Sent in the background with up to 3 retries (2 s, 10 s, 60 s) in memory only, so a dead or restarting server never delays an answer; when the attempts run out there is one log
  line. Groups and other statuses are ignored. `/internal/bot` is not under `/api/`, so the public client host does not proxy it: `stats.mjs` talks to the server directly.
* **`probe.mjs`:** answers one question: can the bot write first to someone who allowed it in the Mini App but never pressed Start? Send to a test account; `ok` means yes, `error 403 ...` means no.
  The text is fixed in the file on purpose (it is not in `texts.json`). Exit code 0 ok, 1 refused / no token, 2 bad id.
* **`stats.mjs`:** per UTC day, oldest first: logins, logins without write access, the cohort of first logins without write access and how many of it are reachable now / still not,
  who became reachable that day by "allow" or by Start, blocks; then the totals of `now`. Exit code 0 ok, 1 the server could not be asked (503 = no secret on the server, 401 = secrets differ, unreachable)
  or answered with a stats shape that lacks a field the table prints ("unexpected stats shape: ..."; a renamed key never prints as 0), 2 bad arguments.

## The nudge (bot engagement, round 2)

The server decides who is due and with which values; the bot only renders and sends (`.claude/design/bot-engagement/DECISIONS.md`, D10). Nothing here runs against the real Telegram unless the
owner starts the bot, and the server sends nothing while `Engagement:Mode` is `off` (the default).

* **Polling:** every `pollAfterSeconds` the server asked for (clamped to 15..600 s) the bot calls `GET /internal/bot/due`. The server reserves what it returns, so a message is handed out once. A failing
  server (no answer, 5xx, a wrong secret, a broken answer) backs the polling off 15, 30, 60 ... 600 s; one log line per distinct failure; the command replies are never affected.
* **Sending:** the text is `texts[variant % texts.length]` of the message's kind from `messages.json`, its `{slots}` filled with the server's values (HTML-escaped). The keyboard is what the server lists:
  `create` and `mute` are callback buttons, `enter` opens the Mini App with `?enter=1` (the client then enters the game directly when the account has exactly one character). A text with a slot
  the bot or the server does not know, an unknown kind or an unknown button is **refused and reported**, never sent half-right. Sends are at least 1.1 s apart; a 429 waits `retry_after` (at most
  3 tries). Every outcome goes back as `POST /internal/bot/sent` (`ok`, or the Telegram error code; 403 means the person blocked the bot) with the same bounded retry as a Start.
* **Taps:** `callback_query` joins `allowed_updates`. A tap is answered (`answerCallbackQuery`) first, always; the work then runs in the background, one person at a time. `create` opens the name
  choice (next section); `mute` calls `POST /internal/bot/mute` and answers `muteDone`; the tapped message loses its buttons (`editMessageReplyMarkup`, errors ignored). A mute that the server cannot take
  leaves the buttons and sends nothing.
* **`/notify`:** the fourth command: unmutes (`POST /internal/bot/mute`, `muted:false`) and answers `unmuteDone`. It is in `texts.json` (`commands`, `help`); it reaches the live command list only when
  the owner lets `apply.mjs --send` run.
* **Data:** at start the bot loads and validates the engagement data folder (`engagementData.mjs`). A missing or invalid folder is one log line: no due polling, no tap or `/notify` handling (a tap is
  still answered), the command replies keep working. Without `Bot__InternalSecret` the engagement is off as well.

## The story and the event messages (bot engagement, round 3)

Same path as the nudge, no new code per kind (`.claude/design/bot-engagement/DECISIONS.md`, D11). The kinds `story`, `killed`, `levelUp`, `stopped` and `found` are ordinary due messages: buttons `["enter","mute"]` (no `create`),
`{slots}` filled from `due.slots` (`hero`, `kills`, `level`, `fromLevel`, `toLevel`, `skill`, `hours`). The server also sends `group`, which text list of the kind to use: `texts` (the default), `liveTexts` or `idleTexts`
(`story` only: the server checked at send time that the hero is still fighting, or that auto-battle is off with no recorded reason). The bot takes `messages[kind][group][variant % n]`; a missing or unknown `group`, or a kind
without that list, means `texts`. A list that is present but empty, an unknown slot or a slot without a value is refused and reported `sent ok:false`, like any message it cannot render. The JSON shapes are pinned by
`test/fixtures/{due,create-hero,stats}.sample.json`, which the stub game server and the tests read instead of hand-typed bodies (the server's contract tests compare its JSON keys with the same files).

`found` (the auto-hero build) is the stop on a find: the hero's auto-battle ended because the epic stick «Палка для крапивы» landed in its bag (away-log stop reason `found`; the server's `EngagementPolicy`,
`docs/PROTOCOL.md`). Slots `hero`, `level`, `kills`; an event like `killed`, so it replaces that away period's `story`; `group` is `texts`. The bot needs nothing special for it: the kind is in `KINDS` of
`engagementData.mjs` (so the validator and the loader know it), its texts are `messages.found.texts`, and `due.sample.json` carries a `found` item that the render tests and the whole-service test send. The
validator lets the epic stick, the waiting report to Constable Hale and "ждёт тебя в игре" through in exactly their words and in this kind only (`FACTS` in `engagementData.mjs`), and since the nettle patch it also
refuses any other talk of a drop (`drop-claim`); see `shared/bot/engagement/README.md`.

## The name choice (bot engagement, round 4)

"Create for me" lets the player pick the hero's name (`.claude/design/bot-engagement/DECISIONS.md`, N1..N4). The server alone decides what a valid, free name is; the bot only passes names along.

1. A tap on `create` (also on a nudge that was sent before this round: the callback data is the same) calls `POST /internal/bot/name-options` with `{telegramId, firstName, username}` (Telegram's `first_name` and `username` as the tap
   shows them; `null` when missing). The player already has a hero: `createExists` + the Enter button, as before. Otherwise the server answers three free names and the bot sends `namePrompt` with **one button per name**:
   the label is the name, `callback_data` is `name:<Name>`. The tapped nudge keeps its buttons (a second tap asks again, shows fresh names and takes the old prompt's buttons off).
2. A tap on a name button, or a plain text typed while that chat is waiting, calls `POST /internal/bot/create-hero` with `name` (the tapped name as the button has it; the typed text trimmed and cut to 64 characters, otherwise
   unchanged: the bot never checks the name rule). Made: `createDone` + the Enter button, the prompt loses its buttons, the wait ends. `name_taken` answers `nameLost` (after a button) or `nameTaken` (after a typed name),
   `name_invalid` answers `nameInvalid`; each carries a fresh set of three buttons (another `name-options` call), takes the old prompt's buttons off and the wait goes on. Any other refusal, a bad answer or a server that does
   not answer: `createFail`, the wait ends. The four texts (`namePrompt`, `nameTaken`, `nameInvalid`, `nameLost`) are in `messages.json`; nothing is worded in the code.
3. **The wait is the only state**, in the bot's memory: chat id to `{until, promptMessageId}`, `NAME_WAIT_MS` = 10 minutes, at most 5000 chats at once (past it the longest waiting one is dropped), expired entries dropped on access.
   A text counts as a name only when it is a private, human, plain text message that is not a command, the chat is waiting and the wait is not over; anything else is ignored with no reply, no server call and no log line. A
   command message (`/start`, `/help`, `/notify`, ...) ends the wait. A bot restart empties it (a name typed after that is ignored; the old name buttons still work, they carry the name). A person's taps and texts are served one
   after the other (the per-person queue), so a text sent right after a tap is judged after the prompt is out.
4. The names the server proposes are checked only as far as a keyboard needs: one to three non-empty strings, no space, at most 48 characters (so a tap can be read back) and within Telegram's 64 bytes of `callback_data` with the
   `name:` prefix. Anything else is a `createFail`: a wrong keyboard is worse than a failure. An unknown or malformed `name:` button is answered and ignored.

## What the Bot API cannot do (owner's checklist)

The profile photo, the description picture and the Mini App registration (`/newapp`: title, description, photo, URL, short name) exist only in BotFather:
see `.claude/design/telegram-bot/OWNER-CHECKLIST.md`.

## Running in the release stack

The bot is the third service of `release/docker-compose.yml` (`bot`, image `webrpg-bot:release`), built by `release/publish.ps1` from `release/Dockerfile.bot` next to the server and
client images. The text pack and the engagement data folder (`shared/bot/engagement/*.json`, same relative path under `/app`) are baked into the image (a change to either goes live
with the next publish; the server image gets `rules.json` and `names.json` at `/app/engagement-data`); the token is not: it comes from the publish run's
environment (`dotnet user-secrets`), like the server's, and so is `Bot:InternalSecret`. It needs no ports and no database; it reaches `api.telegram.org` and the game server over the
compose network (`WEBRPG_SERVER_URL=http://server:5000`, so it starts after `server`). `publish.ps1 -Rollback` puts the previous
bot image back too (if there is one). Do not run the bot on the dev PC at the same time as the release container (one poller per token). The release builds from commits only, so
`texts.json` and `tools/telegram-bot/` must be committed on `develop` before the publish; without a token the bot container exits and Docker keeps retrying.
