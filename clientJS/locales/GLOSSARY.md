# Russian glossary of the client UI

One game concept, one Russian word. Every `ru` cell of `ui.csv` follows this file; a new term is added here first. Checked against the
Russian already in the game: the quest and NPC texts in `shared/maps/dion_world/location-data.json`, the bot in `shared/bot/texts.json` and
`shared/bot/engagement/messages.json`, and the Russian strings that were in the client before the table (the hints, the journal). Written by
the game-designer, 2026-11-09. Item, NPC, skill, monster and quest names come from the server and are not translated here.

## Voice and form

* **"ты", singular, imperative**: Войди, Выбери, Нажми. The bot and every quest line say "ты"; never "вы" (the old hints said "вы" and were changed).
* **The hero is "герой", in the third person** (`Герой стал сильнее`). No past-tense verb about the player himself (`ты стал`): the player's gender is unknown.
* **Short.** Russian runs 20-30 % longer; take the shorter good word (`Сумка`, not `Инвентарь`; `Квесты`, not `Журнал заданий`).
* **Sentence case** for buttons and lines, CAPITALS where the English caption is in capitals. A name after a colon or inside «» stays in the nominative
  (`Убить: {target}`, `Бросить квест «{name}»`): a placeholder is never declined.
* **Typography**: `ё` is written (ещё, мёртв); button names inside a sentence go in «» (`«Использовать»`); the dash is ` — `; three dots `...` as in English.
* **Numbers**: `HP`, `MP`, `XP` stay Latin right after a number (`+25 XP`, `20 MP`; MMO habit, and the journal already says so); in a sentence the words
  are `здоровье`, `мана`, `опыт`. Seconds: `с` (`15 с`). Counts: `x{count}` stays `x`. Gold: `{n} зол.` after a number (the abbreviation does not decline,
  so 1, 21, 31 read right), a caption `Золото: {n}`.
* **Plurals** (`tn`): `one` = 1, 21, 31...; `few` = 2-4, 22-24...; `many` = 0, 5-20, 25-30...; `other` = fractions (genitive singular).
* **No position claims about the interface** (справа, слева, внизу, сверху): the layout differs between a phone and a desktop. Name the thing instead
  (`на панели`, `в трекере квестов`, `кнопка ⚡`).
* **Quest and NPC texts that name a control quote it in «» exactly as the `ru` cell** (`нажми «Надеть»`, `кнопкой «Купить»`). When a label here changes,
  grep `location-data.json` for the old one (see "Labels the data quotes").

## Terms

| English | Russian | Why |
|---|---|---|
| hero / character | **герой** | the bot, the pitch and the NPC data all say "герой"; never "персонаж" |
| quest | **квест** (masc.) | the bot and the design notes say "квест" (about 25 times); "задание" is in one NPC line only. The bounty board stays «Доска заказов», a bounty is «заказ» |
| level | **уровень**; before a number **Ур.** | `Ур. 3` is already in the hotbar; one short form on every plate |
| experience | **опыт**; after a number **XP** | the data says "опыт"; the journal shows `+25 XP` |
| gold | **золото**; after a number **зол.** | data and bot; "монеты" only in an NPC's speech; never "{n} золота" (declension) |
| inventory / bag | **сумка** | the data says "открой сумку", "в сумке"; not "инвентарь", "рюкзак" |
| item | **вещь** | the data says "выбери вещь"; not "предмет" |
| gear, equip / unequip | **снаряжение**, **Надеть** / **Снять** | data and bot; weapon = **Оружие**, armor = **Броня** |
| skill | **навык** | the data says "навык «Charge»", the toast "Новый навык"; the bot now says "навык" too |
| hotbar | **панель** ("на панели внизу") | the data's word |
| cooldown | **перезарядка** | the data: "дождись перезарядки" |
| quest tracker | **трекер квестов** | the list of active quests on the HUD; no side or corner is named |
| health / mana | **здоровье** / **мана** (`HP`, `MP` after a number) | the data and the old hint say "здоровье" |
| auto-attack / auto-battle | **автоатака** / **автобой** | "автобой" is the bot's word (26 times); the mode names pair like the English |
| effects (buffs) | the five names are nouns: **Путы**, **Страх**, **Рывок**, **Замедление**, **Оглушение**; stacks = **наложение** | no general word is on screen; "эффект" if one is ever needed; "Рывок" is how the data names Charge |
| shop / merchant | **лавка** / **торговец** | the data: "в лавке", "торговка Орла" (the server's gossip row still says "Магазин", see below) |
| craft | window **Ремесло**, button **Сделать**, **рецепт**, place **мастерская** | the bot says "ремесло"; the data says "сделай"; "Создать" is kept for creating a hero |
| journal / quest log | **Журнал** (discoveries, achievements) / **Квесты** | two windows, two names |
| settings, hints | **настройки**, **подсказки** | the bot's words |
| loot | **добыча** (on the ground), **трофеи** (what is sold) | the data |
| monster, NPC | **монстр**, **NPC** (Latin) | the hints already say so |
| gather / collect | **добыть** / **собрать** | gathering from a node vs holding items; "добыча ресурсов" is the bot's phrase |
| report / hand in | **доложить** / **сдать** | the data says "доложи" ten times; hand in = turn in |
| reward, target | **награда**, **цель** | |
| enter the game | **В игру** | the bot's button |
| log in / out / register / account | **Войти** / **Выйти** / **Регистрация** / **аккаунт**; session = **сеанс**; email = **Почта** | |
| the game's name | **Interlude T Online** (not translated) | the product name, as the bot says; decided 2026-11-09 |

## Labels the data quotes

Quest texts in `location-data.json` name these on-screen words; keep them in step with the `ru` column: «Надеть» (quest 31), «Продать» and «Купить»
(33), «Использовать» (33), the crafter's gossip row «Ремесло» (34; the server sends that word), the window «Настройки» and the «кнопка ⚡» of auto-battle (36),
«Купить» (37). Skill and recipe names («Charge», «Wooden Shield») come from the server in English and stay as they are.

## Open items (not mine to change)

1. **The server's shop row says "Магазин"** (`server/src/Gameplay/Controllers/NpcInteractionController.cs:64`), the game's texts say "лавка"
   (hint, quest 33). One word in server code (server-developer), or the glossary turns to "магазин" and the texts follow.
2. **The store blurb says "скиллами"** (`shared/bot/texts.json`, `description`): genre slang in a pitch, left as it is.
3. **`clientJS/index.html` has `<title>WebMmorpg</title>`**, outside the table (developer).
