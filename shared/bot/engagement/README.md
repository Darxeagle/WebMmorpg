# Bot engagement data

Written by the Game Designer, read as data by the code (DECISIONS D8). Russian is in `messages.json` only; this file is English. The three JSON files described below sit in this folder.

| File | What | Read by |
|---|---|---|
| `messages.json` | every text and button label the bot and the banner show | the bot (round 2-3), the client banner (a generated copy, `clientJS/tools/syncBotBanner.mjs`) |
| `rules.json` | numbers only: send window, nudge delay, caps, back-offs, thresholds | the server (round 2-3), the client (`banner`) |
| `names.json` | stems + endings, stoplist, limits for the generated hero names; `variantEndings` for the variants of the player's own name (round 4) | the server (round 2, round 4) |
| `messages.en.json` | the English texts and labels of the first-message flow only (first-message brief, "Languages"): the kinds `createDone`, `createExists`, `createFail`, `namePrompt`, `nameTaken`, `nameInvalid`, `nameLost` (same slots and variant counts as the Russian ones) and the buttons `create`, `enter`, `useName`, `random`. The bot picks English for every Telegram `language_code` except `ru`, and falls back to `messages.json` per key; nudges, stories and the other kinds stay Russian. `shared/bot/texts.en.json` holds `welcome`, `welcomePlayOnly`, `playButton` | the bot |

## Check

```
cd tools/telegram-bot
node engagementData.mjs [<dir>] [--location <location-data.json>] [--no-location]   # errors, warnings, counts; exit 1 on an error
node --test test/engagementData.test.mjs                                              # the committed files + one failing case per check class
```

The check refuses: a shape that is not D8's, a slot outside the registry / unlisted / unused, HTML other than `<b>`/`<i>`, emoji, lengths (banner 110, others 600,
Telegram 4096 with the longest slot values), Latin words other than the product name, commands the bot does not answer, the forbidden-claims table (XP amounts, loot
judgements, any drop, a stop reason after a restart, "still fighting" outside its flagged group, a death penalty, invented rewards...), rules out of range or inconsistent,
generated names that break the server rule, repeat, hit the stoplist or contain a bad word, and (with the location data at hand) a stoplist that misses an NPC name.
Round 4 (name choice) adds: the four name kinds; `nameInvalid` must state the two length limits of the game's name rule as its only digits (every other kind may carry none); the validator reads them out of its `SERVER_NAME_RE` line (the server's `[A-Za-z0-9_]{3,16}`), not from `names.json`, whose `minLength` / `maxLength` bound only the generated names and `variantEndings` and name the rule's words
(Latin letters, digits, underscore); each name text must tell the player what to do (choose or type a name; it need not say where the buttons are); no name text or nudge may promise a rename or say the bot picks the name; no name reply may promise strength;
`variantEndings` must be at least 10 lowercase `[a-z]{1,4}` endings, no repeat, none a stoplisted word, none leaving no room for a name of `minLength`, and none may turn one of ~190 typical first names
(`TYPICAL_NAMES` in the script: Anna, Maksim, Gleb, Ruslan, Artur...) into a name that holds a bad word ("Gleb" + "al" = "Glebal").

Facts the game does have (auto-hero build): an entry of the forbidden-claims table may let a fact through in exact words and in named kinds only (`allow` / `FACTS` in `engagementData.mjs`; the phrase is blanked out
of the text before that entry is tested, so every other claim of the sort still fails). Today: in `found` the «эпическую Палку для крапивы» (loot judgement; the item's data says "Эпическая"), «задание доложиться констеблю»
(quest) and «ждёт тебя в игре» (feeling); in `createDone` «из крапивы выпадает что-то необычное» and «Как выпадет, я напишу» (the `drop-claim` entry, which refuses every other talk of a drop in every kind). A new
text that needs another such phrase is a change of that table, with its test, not a reword of the text.

## Slots and the facts behind them

A slot is `{name}` in a text. Values are plain text; the bot HTML-escapes every value (names are `[A-Za-z0-9_]`, skill names are English words). Numbers are bare digits:
the texts never decline a noun after a number ("побед в бою — {kills}", "на {level} уровне").

| Slot | Value | Source |
|---|---|---|
| `hero` | the hero's name | character row |
| `kills` | monsters killed while the hero was an orphan (away); in `found`, the kills of the saved away log up to the find | the away log |
| `level` | level now | character row |
| `fromLevel` / `toLevel` | level at departure / now (`toLevel > fromLevel`) | the away log |
| `hours` | whole hours away, at least `story.minAwayHours` | the away log |
| `skill` | names of the skills with an unlock level in `(fromLevel, toLevel]`, joined with ", " (today: Whirlwind Slash 4, Rallying Cry 6, Execute 8) | `skill_casts.json` `UnlockLevel` |
| `gold`, `days` | in the registry, used by no text (an away hero earns no gold; a day count would need declension) | - |

## When each kind is used (the conditions the round 2-3 code must honour)

* `nudge`: reachable, not muted, no hero (never created, or left). Buttons: create, enter. Every text names the `create` button by its label («Создай за меня», `messages.buttons.create`).
* `story`: away at least `story.minAwayHours` with at least `story.minKills` kills, no recorded stop reason. Three groups, one is chosen at send time:
  * `texts`: no claim about the hero's state; usable when nothing was checked.
  * `liveTexts`: ONLY when the server checked at send time that the hero is still in the world with auto-battle on. They say "still in battle".
  * `idleTexts`: ONLY when the server checked at send time that auto-battle is off and no stop reason was recorded (typically after a restart). They say "not in battle", never why.
  The variant inside a group is `texts[telegramId % texts.length]`. A bot that reads only `texts` is correct; the other two groups are optional (additive to D8).
* `killed`: the recorded stop reason is "died". `stopped`: reason "timeout" or "error" (the texts fit both). `found` (auto-hero build; slots `hero`, `level`, `kills`): reason "found", the auto-battle ended because the
  epic stick «Палка для крапивы» landed in the hero's bag (the only item whose data says a find ends the fight, so the texts name it). The texts may also say that the report to Constable Hale is waiting (the server
  knows the auto quest is offered, not taken). `levelUp`: at least one skill name falls in `(fromLevel, toLevel]`.
  Achievements at levels 5, 10 and 15 are real but not messaged (one text pool cannot serve a skill and an achievement; a story shows `{level}`).
  These four replace that day's story and wait for the window (dropped after `events.dropAfterHours`).
* `createDone`: right after the server created the hero AND switched auto-battle on (it says so). Since the nettle patch variant no. 1 says the hero hits the nettle and promises "Как выпадет, я напишу": that
  promise is kept by the `found` stop and ships only with it. `createFail`: any other outcome of the tap.
* `namePrompt`, `nameTaken`, `nameInvalid`, `nameLost` (round 4, DECISIONS N1/N5; first-message brief 2026-11-09; no slots): "create for me" no longer makes the hero at once. The `create` tap on a player without a hero is answered by
  the picture of the client's name window with one proposed name typed in; the caption is the text of `namePrompt`, an empty line and the proposed name in bold (the bot adds the name: no text holds one), the buttons are
  `buttons.useName` and `buttons.random`, and the chat waits for a typed name. A tapped or typed name that the server refuses as taken gets `nameLost` (tapped) or `nameTaken` (typed); a typed name that breaks the rule
  gets `nameInvalid`; each of the three is the caption of a fresh proposal. A made hero gets `createDone`. In the text fallback (no picture) the same texts travel with three name buttons, so they say "выбери из предложенных"
  and never "the name below". Each text invites the player to choose a proposal or type a name; none promises strength, a reward or a rename (there is none); `namePrompt` is the owner's one sentence («Введи имя или выбери
  из предложенных», one variant on purpose, so the validator warns "1 variant(s)") and does not name the Latin rule: `nameInvalid` states it with its real limits (3 and 16 today, checked against `SERVER_NAME_RE` in the validator)
  when a typed name breaks it. The three nudge texts say the bot offers a name (also from the player's own) that the player takes, rerolls with «Случайное» or replaces with their own: the bot no longer picks the name.
* `createExists`: the tap found a hero already there (`create-hero` answers `created: false` with the hero's name), for example a second tap on an old nudge or a hero the player made in the game.
  Slot `hero` only. It says that the player has this hero and that the game is one tap away (the bot adds the «Войти в игру» button, like `createDone`); it never says the hero is fighting,
  where it stands or what it will do, because a hero the player controls can be in any state.
* `muteDone` / `unmuteDone`: answers to an OLD message's mute button still in a chat (`muteDone`) and to `/notify` (`unmuteDone`). There is no mute button any more (owner, 2026-11-09): no message carries it, the
  `buttons.mute` label is deleted (the validator accepts a file with or without it) and no text may offer it. `muteDone` still tells the player that `/notify` brings the news back; `unmuteDone` may point at Telegram's own
  mute of the chat, the only way left to stop the messages besides blocking the bot.
* Button labels (`buttons`): `create` («Создай за меня», the welcome's and the nudge's button), `enter`, `useName` («Использовать это») and `random` («Случайное») of the name step, `allow` and `openBot` of the canvas banner.
* `banner`: canvas strip, one text per player (client's choice), with the two buttons allow / openBot. Pressing either turns it into the quest-tracker prompt for the rest of that launch; the next launch starts with the strip again.
* `bannerQuest`: the one-line title of the prompt that takes the strip's place after a press, as the FIRST row of the HUD quest tracker (owner's wording, 2026-11-06), until the bot can write to the
  player; a tap on it asks again. Drawn by the client only, never sent through the bot.

## Names

`Stem + ending` (stems capitalised, endings lowercase), 40 x 24 = 960 names, 4 to 8 letters. The server redraws on a case-insensitive clash or a stoplist hit; after
`maxAttempts` (5) clashes it appends `tailDigits` (2) random digits to a drawn name (still within `maxLength`); if that clashes too, the creation fails (`createFail`).
`variantEndings` (round 4): 24 lowercase endings of 2 to 4 letters ("Maksim" + "or" = "Maksimor") that the server appends to the player's own name (shortened to fit `maxLength` first) to offer a free variant of it; they are not
`endings` (the generator's), and the server checks every candidate with the usual rules. The list was screened by hand against about 190 transliterated first names with a broader bad-word list than the validator's;
the validator keeps checking its own `BAD_SUBSTRINGS` against the same names. Endings left out on purpose: `al`, `at` ("Glebal", "Glebat"), `us` ("Ruslanus"), `dor`, `dar`, `dan` ("Arturdor"), `it`, `ith` ("Maratit" holds
"tit"; after a name ending in "sh" they spell "shit"), `yn` ("Olgayn" holds "gay"), `ax` ("Ruslanax" ends in a Russian curse). `tailDigits` is also the length of the
last-resort number the server appends to the player's own name when no variant is free.
`tailDigits` is an addition to D8's `names.json` shape, and so is `stoplistSubstringMinLength` (5): a stoplisted word of at least that many letters is also refused inside a longer name
(shorter ones like "rat" only as a whole name); the server and the validator both read this one number from the file. The stoplist holds every word of every NPC, monster and vendor name of `location-data.json` plus a few famous
fantasy names; when the game gets a new NPC, run the check with the location data: it names the missing token.
