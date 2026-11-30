# Telegram bot

The bot of the game (stage 4 of `.claude/design/product/ROADMAP.md`; brief: `.claude/design/telegram-bot/BRIEF.md`).
Plain Node (>= 20), **one dependency** (`@napi-rs/canvas`: prebuilt binaries, no system packages; it draws the hero name onto the picture of the name step), no build
step. Run `npm ci` once in this folder before the tests or the bot (the release image does it itself). Every text it says or sets comes from `shared/bot/texts.json` and
`shared/bot/engagement/messages.json` by field (the Game Designer owns them); nothing is worded in the code. Its pictures (`start.<lang>.gif`, the name window of each language) are in `shared/bot/assets/`.
The first message and the name step are also in **English** (picked per update from Telegram's `language_code`, see "Languages"); everything else the bot says is Russian.

| File | What it does |
|---|---|
| `bot.mjs` | the service: `/start` (ONE animation message, see "The first message"), `/play` (Play button), `/help` (help + Play button), `/notify` (turns the messages about the hero back on). Private chats only (Telegram allows `web_app` buttons only there); anything else is ignored. Long polling, so no public address is needed. It also reports to the game server what only the bot sees: a Start (any private command message), and a block / unblock (`my_chat_member`), and runs the nudge (`engagement.mjs`). |
| `engagement.mjs` | the nudge and the story / event messages (bot engagement rounds 2 and 3): renders the messages the game server says are due (text group and variant, slots, keyboard), sends them through a paced queue, answers the taps on their buttons and `/notify`, and reports every outcome. Since round 4 it also runs the name choice of "create for me" (below), now a picture step. The pure parts (`renderMessage`, `renderReply`, `renderNameChoice`, `renderNameStep`, `actionFor`, `clampPollSeconds`) are unit-tested. The kinds it sends: `nudge`, `story`, `killed`, `levelUp`, `stopped`, `found`. |
| `language.mjs` | the language of the first-message flow: `languageOf(from)` (`ru` / `ru-*` is Russian, everything else English: the rule of the client's `clientJS/src/i18n/detect.js`), `textsFor` / `dataFor` (the English overlay laid over the Russian files key by key), `hasOwnKind` / `hasWelcomeText` (does a language have its OWN caption), the lists of what is localized. No I/O. |
| `namePicture.mjs` | draws a name into the name window of one language: `template.png` (the real client's window with an empty field) + `spec.json` (where the text starts, size, colour, the longest width, the caret) in `shared/bot/assets/name-window/<lang>/`, and the font file the spec names (shared, one level up). `loadNamePictures()` loads every language folder that works. `@napi-rs/canvas` is imported only when a renderer is made. A name is drawn per request and kept in a cache of 64 per language. |
| `engagementData.mjs` | loads and validates the engagement data folder (`messages.json`, `rules.json`, `names.json`: the Game Designer's); the bot refuses to send anything when it is invalid. The `mute` button label is optional (the button is gone). It also reads the English overlay `messages.en.json` when there is one and checks it as a partial copy of `messages.json`. Also a command line check: `node engagementData.mjs [dir]`. |
| `serverApi.mjs` | the client of the game server's `/internal/bot` API (`postStarted`, `postBlocked`, `getStats`, `getDue`, `postSent`, `postNameOptions`, `postCreateHero`, `postMute`), secret in the `X-Bot-Secret` header; its errors never contain the secret, the URL or the query. |
| `probe.mjs` | the "point 0" check: sends ONE fixed neutral message (no buttons) to one Telegram id. Dry run by default. |
| `stats.mjs` | the owner's daily numbers from the game server (who could not be reached, who became reachable), as a table or JSON. Read-only. |
| `apply.mjs` | sets the bot profile through the Bot API from the text pack: name, short description, description, commands, menu button. Dry run by default. |
| `texts.mjs` | loads `texts.json` and checks every Telegram limit (plus the brief's rules: no "Lineage", only supported HTML). Both programs refuse invalid texts. `loadTextsOverlay` / `validateTextsOverlay` do the same for the English overlay `texts.en.json`. |
| `config.mjs`, `telegram.mjs` | token / secret / URL / asset paths configuration; a tiny Bot API client (JSON calls and multipart uploads, written by hand so a caption keeps its line breaks) whose errors never contain the token. `netError.mjs` is the one place that turns a failed fetch into a URL-free reason (both clients use it); `common.mjs` holds what the modules share: `parseCommand`, `privateCommand` (the one guard for "a human's command in a private chat"), `isPositiveId`, `createKeyedQueue` (one person at a time) and `sleep`. |
| `test/` | `node --test` in this folder: the checks, the replies, the whole service, the first message and the name step in both languages (`first-message.test.mjs`), the language rule, the merge and the checks of the English files (`language.test.mjs`), the renderer (on synthetic windows in `test/fixtures/name-window/{en,ru}/` and on the shipped files of both languages), the apply / probe calls against a local fake Telegram (it also takes uploads and refuses what Telegram would refuse), and the server reports and `stats.mjs` against a stub game server. Nothing reaches the real Telegram or a real game server. |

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
cd tools/telegram-bot && npm ci                 # once: installs the one dependency (@napi-rs/canvas)
cd tools/telegram-bot && node --test            # the tests
node tools/telegram-bot/engagementData.mjs      # the data validator for shared/bot/engagement (errors and warnings, exit code 1 on an error)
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
  line. The one exception is `/start`: its welcome waits (at most 2 s, `START_ASK_MS`) for the server's answer to this very report, see "The first message". Groups and other statuses are ignored. `/internal/bot` is not under `/api/`, so the public client host does not proxy it: `stats.mjs` talks to the server directly.
* **`probe.mjs`:** answers one question: can the bot write first to someone who allowed it in the Mini App but never pressed Start? Send to a test account; `ok` means yes, `error 403 ...` means no.
  The text is fixed in the file on purpose (it is not in `texts.json`). Exit code 0 ok, 1 refused / no token, 2 bad id.
* **`stats.mjs`:** per UTC day, oldest first: logins, logins without write access, the cohort of first logins without write access and how many of it are reachable now / still not,
  who became reachable that day by "allow" or by Start, blocks; then the totals of `now`. Exit code 0 ok, 1 the server could not be asked (503 = no secret on the server, 401 = secrets differ, unreachable)
  or answered with a stats shape that lacks a field the table prints ("unexpected stats shape: ..."; a renamed key never prints as 0), 2 bad arguments.

## The first message (`/start`)

`/start` in a private chat is ONE message (brief: `.claude/design/first-message/BRIEF.md`):

1. The bot reports the Start to the game server (`POST /internal/bot/started`) and **waits for its JSON answer, at most 2 s** (`START_ASK_MS`). The answer carries `canCreate` (`docs/PROTOCOL.md`): the
   server would answer this person's "create for me" (`Engagement:Mode` on, or allowlist and listed). Only `canCreate === true` counts: a missing field (an older server), a refusal, a failure, a
   wrong secret or a timeout all mean "no". That one attempt IS the report: when it fails, the report goes into the background queue with its usual retries (the failed attempt counts as the first), so
   a Start is never lost. Without a server secret nothing is asked.
2. The reply is one `sendAnimation`: `shared/bot/assets/start.<lang>.gif` (the real client's name window in that language, an empty field, a blinking caret), the welcome as the HTML caption (below), and the keyboard, one button per row:
   the Play `web_app` button (`texts.playButton`) and, only when `canCreate` was true and the engagement can serve the tap (a game server secret and valid data), the `create` button
   (`messages.json` `buttons.create`, callback `create`). **The caption matches the keyboard:** with the `create` button it is `texts.welcome` (it may talk about "create for me"); with the
   Play button only it is `texts.welcomePlayOnly`, an OPTIONAL key of `shared/bot/texts.json` (same 1000-character limit and HTML check as `welcome`, both in `texts.mjs`); a pack without it, or with a blank
   one, uses `welcome` for both, so the game designer writes both texts. The first upload of each animation file keeps its `file_id` (one id per file: the English and the Russian GIF are two files); later welcomes send that id and skip the upload (a refused id is dropped and the file uploaded again).
3. **Fallback:** no GIF file, a Telegram error, or a caption over Telegram's 1024-character limit (`welcome` and `welcomePlayOnly` are checked against 1000 by `texts.mjs`) sends today's text message
   (`sendMessage`, link preview off) with the same keyboard. `/play` and `/help` are unchanged text messages.

## Languages (the first message and the name step)

The bot picks the language **per update** from `from.language_code` (the `message.from` of `/start` and of a typed name, the `callback_query.from` of a tap), no server field needed:
`ru` or `ru-*` (any case, `-` or `_`) is Russian, **everything else, a missing code included, is English**. It is the rule of the client (`clientJS/src/i18n/detect.js`), and a test runs the client's
function on the same codes and compares. What is localized, and nothing else:

| What | English file | Falls back to |
|---|---|---|
| the `/start` animation | `shared/bot/assets/start.en.gif` (Russian: `start.ru.gif`) | the other language's animation, with that language's caption |
| the name window of the name step | `shared/bot/assets/name-window/en/` (Russian: `ru/`; the font is shared, see "The picture files") | the other language's window, with that language's caption |
| `welcome`, `welcomePlayOnly`, `playButton` | `shared/bot/texts.en.json` (a partial copy of `texts.json`) | the Russian text, key by key |
| the kinds `namePrompt`, `nameTaken`, `nameInvalid`, `nameLost`, `createFail`, `createDone`, `createExists`, and the buttons `create`, `enter`, `useName`, `random` | `shared/bot/engagement/messages.en.json` (a partial copy of `messages.json`) | the Russian text or label, key by key |

Still Russian for an English player, by the owner's order: `help` and the `/play` command description (and the Play button of those two replies), `/notify` and its answers (`muteDone`, `unmuteDone`), and every
message the server sends on its own: the nudge, `story`, `killed`, `levelUp`, `stopped`, `found`, with their buttons. A tap on the `create` button of an old Russian nudge by an English player opens the English step.

**A picture and its caption are always in one language.** A language is used for a message only when it has BOTH the picture and its own caption of that message (language.mjs `hasOwnKind`,
`hasWelcomeText`): the person's language first, then the other one. So with no Russian animation a Russian player gets the English animation with the English caption; with no English caption of a kind
(or no English file at all) an English player gets the Russian window with the Russian caption and Russian labels; with no picture of either language the message is text in the person's own language. Only a
**label** or the Play-only welcome may fall back alone: a missing English `random` label shows the Russian one on the English step (key by key, as ordered), and a missing English `welcomePlayOnly` uses the English
`welcome` before any Russian text. The `file_id` cache is per file (`bot.mjs` `createWelcomeSender`).

The English files are checked at start and by `node engagementData.mjs` (`texts.mjs` `validateTextsOverlay`, `engagementData.mjs` `validateTranslations`): a key the Russian file lacks, a broken
HTML tag, an over-long text, a slot list that differs from the Russian one, emoji, a Cyrillic letter, a digit outside the name rule (nameInvalid must state the two limits of the game's name rule, 3 and 16, as digits),
a label that is not plain text or clashes with another label are errors; a missing kind or label and a key the bot does not read are warnings. The Russian honesty table (forbidden claims, Latin words) is made of
Russian expressions and checks only the Russian file. A wrong English file never stops the bot: it is left out with one log line and the Russian texts are used (a wrong RUSSIAN file still stops the engagement as
before). The overlay of another pack file (`WEBRPG_BOT_TEXTS=x/pack.json`) is `x/pack.en.json`; a language is added in `language.mjs` (`LANGUAGES`) and `engagementData.mjs` (`OVERLAY_LANGUAGES`).

## The nudge (bot engagement, round 2)

The server decides who is due and with which values; the bot only renders and sends (`.claude/design/bot-engagement/DECISIONS.md`, D10). Nothing here runs against the real Telegram unless the
owner starts the bot, and the server sends nothing while `Engagement:Mode` is `off` (the default).

* **Polling:** every `pollAfterSeconds` the server asked for (clamped to 15..600 s) the bot calls `GET /internal/bot/due`. The server reserves what it returns, so a message is handed out once. A failing
  server (no answer, 5xx, a wrong secret, a broken answer) backs the polling off 15, 30, 60 ... 600 s; one log line per distinct failure; the command replies are never affected.
* **Sending:** the text is `texts[variant % texts.length]` of the message's kind from `messages.json`, its `{slots}` filled with the server's values (HTML-escaped). The keyboard is what the server lists:
  `create` is a callback button, `enter` opens the Mini App with `?enter=1` (the client then enters the game directly when the account has exactly one character). **There is no mute button any more:**
  the server no longer lists `mute`, and a `mute` in a list (a message in flight, an older server) is skipped, the message still goes. A text with a slot
  the bot or the server does not know, an unknown kind or an unknown button is **refused and reported**, never sent half-right. Sends are at least 1.1 s apart; a 429 waits `retry_after` (at most
  3 tries). Every outcome goes back as `POST /internal/bot/sent` (`ok`, or the Telegram error code; 403 means the person blocked the bot) with the same bounded retry as a Start.
* **Taps:** `callback_query` joins `allowed_updates`. A tap is answered (`answerCallbackQuery`) first, always; the work then runs in the background, one person at a time. `create` opens the name
  choice (next section), `random` is the button of the name step; `mute` (the button of an OLD message still in a chat) calls `POST /internal/bot/mute` and answers `muteDone`; the tapped message loses its
  buttons (`editMessageReplyMarkup`, errors ignored). A mute that the server cannot take leaves the buttons and sends nothing.
* **`/notify`:** the fourth command: unmutes (`POST /internal/bot/mute`, `muted:false`) and answers `unmuteDone`; an `unmute` tap does the same. The muted state and both endpoints stay (a player who muted
  before still gets silence until `/notify`). It is in `texts.json` (`commands`, `help`); it reaches the live command list only when the owner lets `apply.mjs --send` run.
* **Data:** at start the bot loads and validates the engagement data folder (`engagementData.mjs`). A missing or invalid folder is one log line: no due polling, no tap or `/notify` handling (a tap is
  still answered), the command replies keep working. Without `Bot__InternalSecret` the engagement is off as well.

## The story and the event messages (bot engagement, round 3)

Same path as the nudge, no new code per kind (`.claude/design/bot-engagement/DECISIONS.md`, D11). The kinds `story`, `killed`, `levelUp`, `stopped` and `found` are ordinary due messages: buttons `["enter"]` (no `create`),
`{slots}` filled from `due.slots` (`hero`, `kills`, `level`, `fromLevel`, `toLevel`, `skill`, `hours`). The server also sends `group`, which text list of the kind to use: `texts` (the default), `liveTexts` or `idleTexts`
(`story` only: the server checked at send time that the hero is still fighting, or that auto-battle is off with no recorded reason). The bot takes `messages[kind][group][variant % n]`; a missing or unknown `group`, or a kind
without that list, means `texts`. A list that is present but empty, an unknown slot or a slot without a value is refused and reported `sent ok:false`, like any message it cannot render. The JSON shapes are pinned by
`test/fixtures/{due,create-hero,stats}.sample.json`, which the stub game server and the tests read instead of hand-typed bodies (the server's contract tests compare its JSON keys with the same files).

`found` (the auto-hero build) is the stop on a find: the hero's auto-battle ended because the epic stick «Палка для крапивы» landed in its bag (away-log stop reason `found`; the server's `EngagementPolicy`,
`docs/PROTOCOL.md`). Slots `hero`, `level`, `kills`; an event like `killed`, so it replaces that away period's `story`; `group` is `texts`. The bot needs nothing special for it: the kind is in `KINDS` of
`engagementData.mjs` (so the validator and the loader know it), its texts are `messages.found.texts`, and `due.sample.json` carries a `found` item that the render tests and the whole-service test send. The
validator lets the epic stick, the waiting report to Constable Hale and "ждёт тебя в игре" through in exactly their words and in this kind only (`FACTS` in `engagementData.mjs`), and since the nettle patch it also
refuses any other talk of a drop (`drop-claim`); see `shared/bot/engagement/README.md`.

## The name choice (bot engagement, round 4; the picture step: first-message brief)

"Create for me" lets the player pick the hero's name (`.claude/design/bot-engagement/DECISIONS.md`, N1..N4). The server alone decides what a valid, free name is; the bot only passes names along.
The step is a **picture** of the client's name window with the proposed name typed in, as the real client's field would show it (left aligned, a caret after it).

1. A tap on `create` (the welcome's button, or a nudge that was sent before: the callback data is the same) calls `POST /internal/bot/name-options` with `{telegramId, firstName, username}` (Telegram's
   `first_name` and `username` as the tap shows them; a missing one is left out of the body). The player already has a hero: `createExists` + the Enter button, as before. Otherwise the server answers three
   free names (`names[0]` is the one made from the profile) and the bot takes **`names[0]`**, draws it (`namePicture.mjs`) and shows the step:
   * the tapped message is a message with media (the welcome animation, an earlier step): it is **edited into the picture** (`editMessageMedia`, animation to photo; the Bot API lists "animation" among the
     messages it edits and allows any media type for a message that is not part of an album). Anything else (a text message such as a nudge, or an old message Telegram no longer shows to the bot) cannot become
     a picture here: it loses its buttons and a NEW photo message (`sendPhoto`) carries the step. A refused `editMessageMedia` does the same (a new photo message; the tapped message loses its buttons).
   * the **caption** is the text of `namePrompt` (`messages.json`, in the language of the person, see "Languages"), an empty line, and the name in `<b>` (HTML-escaped), always; the keyboard is `buttons.useName` (callback `name:<Name>`, the existing name
     button, one per row) and `buttons.random` (callback `random`). The previous step of the chat loses its buttons unless it is the very message just edited.
2. A tap on `random` asks again **without** `firstName` and `username` (random free names), takes the first of the three that is not the name on the tapped message (read from that message's own
   `name:<Name>` button, case ignored; none known: the first) and edits the same message again with the new picture and caption.
3. A tap on `name:<Name>` (`useName`), or a plain text typed while that chat is waiting, calls `POST /internal/bot/create-hero` with `name` (the tapped name as the button has it; the typed text trimmed and cut to
   64 characters, otherwise unchanged: the bot never checks the name rule). Made: `createDone` + the Enter button, the step message loses its buttons, the wait ends. `name_taken` answers `nameLost` (after a
   button) or `nameTaken` (after a typed name), `name_invalid` answers `nameInvalid`: the caption is that reason, an empty line and the bold name of a fresh proposal (another `name-options` call with the
   profile), on the SAME message after a button tap and on a new photo message after a typed name; the old step loses its buttons and the wait goes on. Any other refusal, a bad answer or a server that does not
   answer: `createFail`, the wait ends.
4. **Fallback to text** (nothing is lost, no crash): without a renderer (the dependency or the files could not be loaded: one log line at start), when a draw fails, when `sendPhoto` fails, when the
   caption would pass 1024 characters, or when `messages.json` has no `useName` / `random` label, the step is the text prompt of round 4: `namePrompt` (or the reason) with **one button per name** (label =
   `callback_data` = `name:<Name>`, all three the server proposed); a tapped nudge then keeps its buttons (a second tap asks again). Names are checked only as far as a keyboard needs: one to three non-empty
   strings, no space, at most 48 characters and within Telegram's 64 bytes of `callback_data` with the `name:` prefix; anything else is a `createFail` (a wrong keyboard is worse than a failure). A picture is
   drawn only for a name of `[A-Za-z0-9_]` up to 16 characters (what the font has and what the server's name rule allows); another name goes the text way.
5. **The wait is the only state**, in the bot's memory: chat id to `{until, promptMessageId}` (the id of the step message), `NAME_WAIT_MS` = 10 minutes, at most 5000 chats at once (past it the longest waiting
   one is dropped), expired entries dropped on access. A text counts as a name only when it is a private, human, plain text message that is not a command, the chat is waiting and the wait is not over; anything
   else is ignored with no reply, no server call and no log line. A command message (`/start`, `/help`, `/notify`, ...) ends the wait. A bot restart empties it (a name typed after that is ignored; the old name
   buttons still work, they carry the name). A person's taps and texts are served one after the other (the per-person queue), so a text sent right after a tap is judged after the step is out.

### The picture files (`shared/bot/assets/`, the artist's)

```
start.en.gif, start.ru.gif          the window with a blinking caret, one GIF per language (a GIF and its template have one pixel size, a test checks it)
name-window/en/template.png, spec.json     the window with an empty field, the gold border of a focused field, and the numbers
name-window/ru/template.png, spec.json     the same in Russian
name-window/NotoSans-Regular.ttf, OFL.txt  the open font (Noto Sans, SIL OFL 1.1), ONCE, named by each spec as ../NotoSans-Regular.ttf
```

The renderer reads these fields of a language's `spec.json` (all numbers are template pixels; anything else in the file is ignored):

| Field | Meaning |
|---|---|
| `image.width`, `image.height`, `image.template` | the size the template must have and its file name |
| `text.font`, `text.sizePx`, `text.minSizePx`, `text.color` | the font file as a path relative to the folder of the spec (`../NotoSans-Regular.ttf`; never absolute, no URL; two languages share one registered font), the size, the smallest size, `#rrggbb` |
| `text.x`, `text.baselineY`, `text.maxWidth`, `text.align` | where the name starts (left aligned, the only alignment drawn), the baseline, the room: a name wider than `maxWidth` shrinks 1 px at a time down to `minSizePx` |
| `text.charset`, `text.maxChars` | the characters a picture may hold (`A-Za-z0-9_`) and the longest name (16) |
| `caret.color`, `caret.width`, `caret.height`, `caret.aboveBaseline`, `caret.gap` | a plain rectangle (no antialiasing), left edge = `text.x` + the drawn width of the name + `gap`, top = `baselineY` - `aboveBaseline` |

The name texts of `messages.json` (`namePrompt`, `nameTaken`, `nameInvalid`, `nameLost`) are the caption of this picture, so the validator (`engagementData.mjs`) no longer asks them to say "ниже" (the buttons are right
under the caption); each must still invite the player to act: a word of choosing or typing (`NAME_ACTION_RE`: выбери, нажми, введи, напиши, ...).

A spec with a wrong or missing field makes the loader throw one error that lists every problem; `loadNamePictures` leaves that language out with one log line (`name picture ru off (...)`), so its players get the other
language's window with that language's caption, and with no window at all the text step.

## What the Bot API cannot do (owner's checklist)

The profile photo, the description picture and the Mini App registration (`/newapp`: title, description, photo, URL, short name) exist only in BotFather:
see `.claude/design/telegram-bot/OWNER-CHECKLIST.md`.

## Running in the release stack

The bot is the third service of `release/docker-compose.yml` (`bot`, image `webrpg-bot:release`), built by `release/publish.ps1` from `release/Dockerfile.bot` next to the server and
client images. The image is `node:22-alpine` plus `npm ci --omit=dev` of this folder's `package-lock.json` (the one dependency, whose prebuilt musl binary of tens of MB needs no system package). The text packs (`texts.json`, `texts.en.json`), the engagement data folder (`shared/bot/engagement/*.json`, `messages.en.json` included) and the pictures (`shared/bot/assets/start.en.gif`, `start.ru.gif` and the folder
`shared/bot/assets/name-window/` with both languages and the font), same relative paths under `/app`, are baked into the image (a change to any goes live with the next publish; the server image gets `rules.json` and `names.json` at `/app/engagement-data`). **The GIF and the name pictures reach Telegram as
uploads from the bot** (`sendAnimation` once, then by `file_id`; `sendPhoto` / `editMessageMedia` with the PNG drawn in memory), so the client image and `release/client.nginx.conf` carry none of them and need no
change. The token is not: it comes from the publish run's
environment (`dotnet user-secrets`), like the server's, and so is `Bot:InternalSecret`. It needs no ports and no database; it reaches `api.telegram.org` and the game server over the
compose network (`WEBRPG_SERVER_URL=http://server:5000`, so it starts after `server`). `publish.ps1 -Rollback` puts the previous
bot image back too (if there is one). Do not run the bot on the dev PC at the same time as the release container (one poller per token). The release builds from commits only, so
`texts.json`, `texts.en.json`, `engagement/messages.en.json`, `tools/telegram-bot/` (with its `package-lock.json`) and the files of `shared/bot/assets/` the bot reads must be committed on `develop` before the publish (the Dockerfile fails on a missing one); without a token the bot container exits and Docker keeps retrying.
