// The data files of the bot engagement feature (shared/bot/engagement/: messages.json, rules.json, names.json, written by the
// Game Designer) and the offline honesty check that every limit and every claim passes before the data is baked into an image.
// The code treats the three files as data; this module only loads and validates them. Nothing here talks to Telegram or the game server.
//
//   node engagementData.mjs [<dir>] [--location <location-data.json>] [--no-location]
//
// prints the errors, warnings and counts; exit code 1 when there is an error. With a location-data.json at hand (the default path inside the
// repository) it also checks that the name stoplist covers every NPC, boss and vendor name of the game.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ENGAGEMENT_DATA_DIR } from './config.mjs';
import { LOCAL_BUTTONS, LOCAL_KINDS } from './language.mjs';
import { checkHtml as checkHtmlSyntax, HANDLED_COMMANDS } from './texts.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The data folder is named once, in config.mjs (what the bot reads and the image copies to); this is that same constant for the command line below. */
export const DEFAULT_DATA_DIR = DEFAULT_ENGAGEMENT_DATA_DIR;
export const DEFAULT_LOCATION_DATA = resolve(HERE, '../../shared/maps/dion_world/location-data.json');

/**
 * The four replies of the name choice (DECISIONS N5): the prompt after "create", and the three reasons a name did not make a hero. No slots; each is the caption of the
 * name picture (one proposed name in bold under it, two buttons: use it, random), or in the text fallback the prompt with the names as buttons. Either way it must
 * invite the player to act: choose a proposal or type a name (NAME_ACTION_RE); it need not say where the buttons are.
 */
export const NAME_KINDS = ['namePrompt', 'nameTaken', 'nameInvalid', 'nameLost'];
/** A word of choosing or typing: выбери / выбрать / нажми / введи / ввести / напиши / впиши / набери (and their forms). Every text of NAME_KINDS must have one. */
export const NAME_ACTION_RE = /выбер|выбир|выбра|нажм|введи|ввест|напиш|впиш|набер|набир/iu;
/** The message kinds of DECISIONS D8 (plus the name choice of round 4), and the button labels. */
export const KINDS = ['nudge', 'story', 'killed', 'levelUp', 'stopped', 'found', 'banner', 'bannerQuest', 'createDone', 'createExists', 'createFail', ...NAME_KINDS, 'muteDone', 'unmuteDone'];
/** Kinds only the game client draws (never sent by the server through the bot): the in-canvas strip and its quest-tracker row. They are short texts, one line of a thin bar. */
export const CANVAS_KINDS = ['banner', 'bannerQuest'];
/** The button labels messages.json must carry: `create` (the welcome and the nudge), `enter`, the two buttons of the name step (`useName`, `random`) and the two of the canvas banner. */
export const BUTTONS = ['create', 'enter', 'useName', 'random', 'allow', 'openBot'];
/** Labels messages.json may carry and need not: the mute button is gone (the bot skips a `mute` in a due list); a label that is still there is checked like any other. */
export const OPTIONAL_BUTTONS = ['mute'];
/** Extra text groups a kind may carry beside `texts` (an additive extension of D8; the bot may ignore them). Each is used only when the server verified its condition at send time. */
export const EXTRA_GROUPS = { story: ['liveTexts', 'idleTexts'] };
/** Allowed slot names: facts the engine records or derives (D8). A new slot is a request to the lead, never a unilateral addition. */
export const SLOT_REGISTRY = ['hero', 'kills', 'level', 'fromLevel', 'toLevel', 'gold', 'skill', 'hours', 'days'];
/** Worst-case slot values, to measure the rendered length of a text. */
export const SLOT_SAMPLES = {
  hero: 'Abcdefghijklmnop', // 16 characters: the server's name limit
  kills: '999999',
  level: '15',
  fromLevel: '15',
  toLevel: '15',
  gold: '999999',
  skill: 'Whirlwind Slash, Rallying Cry, Execute', // every skill with an unlock level, joined
  hours: '168', // the 7-day orphan limit
  days: '7',
};
/** Limits: Telegram's message cap (UTF-16 units, the strict reading) and the project's own (marked "own"). */
export const LIMITS = {
  telegram: 4096,
  banner: 110, // own: the in-canvas strip is thin
  text: 600, // own: a bot message about a hero stays short
  button: 32, // own: an inline button label
  canvasButton: 16, // own: a button inside the canvas banner
};
/** Latin words a text may contain: the product name and the platform. Game item, monster and place names are English in the game and stay out of the texts. */
export const LATIN_ALLOWED = ['Interlude', 'T', 'Telegram'];
/** Fewer variants than this is a warning (the bot rotates variants by player id). `namePrompt` is 1: the owner's one sentence is the caption of the name picture. */
export const MIN_VARIANTS = { nudge: 3, story: 3, killed: 2, levelUp: 2, stopped: 2, found: 2, banner: 2, bannerQuest: 1, createDone: 2, createExists: 2, createFail: 1, namePrompt: 1, nameTaken: 2, nameInvalid: 2, nameLost: 2, muteDone: 2, unmuteDone: 2 };
/** Substrings no generated hero name may contain (English and transliterated Russian). Kept short and specific: a longer list would reject innocent fantasy names. */
export const BAD_SUBSTRINGS = [
  'fuck', 'shit', 'cunt', 'dick', 'cock', 'pussy', 'whore', 'slut', 'bitch', 'nigg', 'fagg', 'rape', 'nazi', 'hitler', 'anus', 'penis', 'vagin', 'porn', 'piss', 'turd', 'tits', 'twat', 'wank',
  'huy', 'hui', 'xuy', 'khuy', 'pizd', 'pidor', 'pidar', 'pedik', 'blyad', 'blyat', 'ebat', 'yebat', 'ebal', 'zhopa', 'suka', 'gavn', 'govn', 'mudak', 'mudil', 'dolbo', 'shlyuh', 'gandon', 'zalup', 'pisd', 'sral', 'srat', 'debil', 'idiot', 'durak',
];
/**
 * Common first names as the server's transliteration writes them (Russian, Ukrainian, a few Tatar and Kazakh ones): the name choice appends a `variantEndings` entry to the
 * player's own name, so no ending may make one of BAD_SUBSTRINGS out of any of these ("Gleb" + "al" = "Glebal" holds "ebal"; "Ruslan" + "us" holds "anus").
 */
export const TYPICAL_NAMES = `Anna Maksim Dmitriy Aleksey Sergey Olga Ivan Pavel Andrey Nikolay Natalya Elena Kirill Artem Denis Vladimir Yuliya Svetlana Alina Dasha Katya Misha Sasha Vika
  Roma Egor Oleg Igor Timur Ruslan Danil Nastya Masha Lena Vova Zhenya Yura Kolya Petya Vasya Tanya Ksenia Marina Irina Galina Lyudmila Tatyana Vitaliy Viktor Bogdan Gleb Stas Lev Max
  Alex Dima Dimon Ilya Vlad Dan Sveta Slava Pasha Zhora Gena Evgeniy Konstantin Mikhail Aleksandr Alexander Daniil Arseniy Matvey Fedor Yaroslav Stepan Semen Leonid Boris Anton Roman
  Yan Kir Nikita Vadim Valeriy Valentin Yuriy Grigoriy Georgiy Ksusha Polina Sofiya Sonya Diana Viktoriya Oksana Vera Nadezhda Lyubov Larisa Zoya Alla Inna Margarita Karina Kristina
  Daria Varvara Veronika Alisa Milana Arina Eva Emma Mia Liza Lisa Nika Zhanna Bella Asya Dina Ayrat Rustam Marat Ildar Artur Rinat Azat Timofey Eldar Said Ali Vano Gosha Lesha Sanya
  Tema Kostya Zhenek Vitya Kolyan Vanya Miron Mark Luka Ruslana Ulyana Yana Rita Tamara Fatima Zarina Leysan Gulnara Aigul Dinara Madina Aydar Almaz Damir Nurlan Askar Bekzat Daniyar
  Yerlan Nazar Taras Bohdan Oleksandr Andriy Volodymyr Mykola Ihor Yevhen Olena Iryna Kateryna Halyna Svitlana Tetiana Mariia Nataliya Dmitry Sergei Evgeny Nikolai Andrei Vitaly Yury
  Aleksei Maxim Yegor`.split(/\s+/);
/** Words that are not part of a name (title articles) when the NPC names are split into tokens. */
const NPC_TOKEN_IGNORE = new Set(['the', 'of']);

const EVENT_KINDS = ['story', 'killed', 'levelUp', 'stopped', 'found'];
const RU_END = '(?![а-яё])';
const RU_START = '(?<![а-яё])';

/**
 * Facts the game DOES have, worded exactly as a text may carry them (AUTO-HERO.md section 3; the item data, the auto quest). An entry of FORBIDDEN_CLAIMS lists
 * the ones it must let through in `allow`: in the kinds a fact names, its phrase is blanked out of the text before that entry is tested, so the fact passes in
 * these words and every other claim of the same sort ("эпический меч", "квест у босса", a drop of gold) still fails. Nothing here is a general permission.
 *  - `epicStick`: the item «Палка для крапивы» is "Эпическая" in its data and a find of it ends the auto-battle (`StopsAutoBattle`): the whole point of the kind `found`;
 *  - `haleQuest`: when the stick lands the hero's auto quest "report to Constable Hale" is offered and not yet taken (the server knows it; the away log does not);
 *  - `heroWaits`: where the hero is after a `found` stop: in the game, at the Watch post;
 *  - `nettleDrop`: the stick is the one thing a nettle drops; `createDone` promises the `found` message for it (the server stops the fight on the find and writes).
 */
const FACTS = {
  epicStick: { kinds: ['found'], re: /эпическ(?:ую|ая)\s+Палк[ау]\s+для\s+крапивы/giu },
  haleQuest: { kinds: ['found'], re: /задание\s+доложиться\s+констеблю/giu },
  heroWaits: { kinds: ['found'], re: /ждёт\s+тебя\s+в\s+игре/giu },
  nettleDrop: { kinds: ['createDone'], re: /из\s+крапивы\s+выпадает\s+что-то\s+необычное|Как\s+выпадет,\s+я\s+напишу/giu },
};

/** `text` with the phrases of `allow` (entries of FACTS) blanked out, for the kinds each fact names. */
const withoutFacts = (text, kind, allow = []) => allow.reduce((rest, fact) => (fact.kinds.includes(kind) ? rest.replace(fact.re, ' ') : rest), text);

/**
 * The honesty table: a regex, the reason, and where it applies. `kinds` (default all) and `groups` (default all) scope an entry;
 * `except` exempts one kind/group; `allow` lists the FACTS it lets through; `warn` makes it a warning. Every entry guards a rule of BRIEF.md "Rules for the messages" or
 * SIZING-design.md (b): only facts the engine records, nothing the game does not have.
 */
export const FORBIDDEN_CLAIMS = [
  { id: 'xp', re: /(?<![a-z])(?:xp|exp)(?![a-z])|опыт/iu, reason: 'experience amounts (and the word) are not a recorded, comparable fact' },
  // nameInvalid is the one text that states numbers (the name rule's length limits); validateMessages checks them against SERVER_NAME_RE instead.
  { id: 'digits', kinds: KINDS.filter((k) => k !== 'nameInvalid'), re: /\d/, reason: 'a literal number: use a slot (or a word); a typed number goes stale when a rule changes' },
  { id: 'loot-judgement', allow: [FACTS.epicStick], re: /редк|ценн|эпическ|легендарн|уникальн|хорош[а-яё]*\s+(?:добыч|трофе|лут|вещ|предмет|снаряж)/iu, reason: 'a "rare"/"good" loot judgement: the engine records no loot quality (the one exception is the epic stick of the kind `found`, whose data says so)' },
  { id: 'drop-claim', allow: [FACTS.nettleDrop], re: /выпад|выпал|выпав|выпас|дроп/iu, reason: 'a drop: the one thing a nettle drops is the epic stick, and only the createDone promise may say so, in its own words (the events carry no loot at all, see loot-facts)' },
  { id: 'loot-facts', kinds: EVENT_KINDS, re: new RegExp(`добыч|трофе|${RU_START}лут|хвост|выпал|собра[лв]|находк|предмет|${RU_START}вещ[ьи]${RU_END}`, 'iu'), reason: 'loot is not in the slot registry: the away log carries no item facts' },
  { id: 'gold', re: /золот|монет|(?<![a-z])gold(?![a-z])|кошел/iu, reason: 'gold: an away hero earns none (it comes only from quests and sales), and there is no text that uses the gold slot' },
  { id: 'penalty', re: /штраф|потерял|потеря|лишил|утратил|без\s+потерь/iu, reason: 'a death penalty (or its absence): the concept\'s penalty is not built, say nothing about it' },
  { id: 'live-claim', kinds: [...EVENT_KINDS, 'createExists'], except: { kind: 'story', group: 'liveTexts' }, re: new RegExp(`всё\\s+ещё|ещё\\s+(?:в\\s+бою|воюет|сражается)|сейчас\\s+(?:воюет|сражается|в\\s+бою)|продолжает\\s+(?:бой|воевать|сражаться|бить)|автобой\\s+(?:работает|продолжает|идёт)|бой\\s+идёт|сражается|воюет${RU_END}`, 'iu'), reason: 'a claim that the hero is still fighting: allowed only in story.liveTexts, which the bot uses only when the server checked it at send time' },
  { id: 'idle-claim', kinds: ['story'], groups: ['texts', 'liveTexts'], re: /не\s+в\s+бою|остановил|остановлен|выключен/iu, reason: 'a claim that the hero is not fighting: allowed only in story.idleTexts (the server checked it at send time)' },
  { id: 'story-reason', kinds: ['story'], groups: ['texts', 'idleTexts'], re: new RegExp(`погиб|${RU_START}пал${RU_END}|пала|убит|убили|ошибк|недел|из-за|потому\\s+что|таймаут|перезапуск|сбо[йя]|умер`, 'iu'), reason: 'a stop reason: after a server restart nobody recorded one, so a story never says why' },
  { id: 'stopped-death', kinds: ['stopped'], re: new RegExp(`погиб|${RU_START}пал${RU_END}|убит|убили|умер`, 'iu'), reason: 'the stopped text covers timeout and error only; a death has its own kind' },
  { id: 'exists-state', kinds: ['createExists'], re: new RegExp(`автобо|${RU_START}бо[йюя]${RU_END}|в\\s+бою|на\\s+поля|дозор|охот|сражает|воюет|сейчас|находится`, 'iu'), reason: 'the hero already existed and the player may control it: its state and place are unknown, say only that it is theirs and the game is one tap away' },
  { id: 'quest-boss', kinds: EVENT_KINDS, allow: [FACTS.haleQuest], re: /квест|задани|босс|заказ|главар/iu, reason: 'quest or boss progress is not recorded by the away log (the one exception is the waiting report to Constable Hale of the kind `found`)' },
  { id: 'duration-band', kinds: ['story'], re: /(?:около|почти|целы[йе]|целую|трое|двое|пару)\s+(?:суток|дн|недел|час)/iu, reason: 'an invented duration: the away length comes from the {hours} slot' },
  { id: 'personify', kinds: EVENT_KINDS, allow: [FACTS.heroWaits], re: /скуча|соскуч|обиж|тоскует|ждёт\s+тебя|переживает/iu, reason: 'a feeling the hero does not have: no invented events (the plain "ждёт тебя в игре" of the kind `found` is where the hero is)' },
  { id: 'reward-promise', re: new RegExp(`награ[дж]|бонус|${RU_START}приз${RU_END}|подар|акци|стрик`, 'iu'), reason: 'a reward or event the game does not have' },
  { id: 'rename', kinds: ['nudge', 'createDone', ...NAME_KINDS], re: new RegExp(`переимен|(?:смен|измен|поменя)[а-яё]*\\s+(?:\\S+\\s+)?(?:имя|имени|именем|${RU_START}ник${RU_END})|(?:имя|имени|${RU_START}ник${RU_END})[^.!?]{0,40}(?:смен|измен|поменя)`, 'iu'), reason: 'a rename does not exist: the name the player picks stays, so no text may say it can be changed later' },
  { id: 'name-strength', kinds: NAME_KINDS, re: /сильн|сил[аеуы](?![а-яё])|мощн|могуч|слаб|прокач/iu, reason: 'a name changes nothing about the hero: no promise about its strength' },
  { id: 'bot-picks-name', kinds: ['nudge', ...NAME_KINDS], re: /подбер[её]т|даст\s+(?:ему\s+)?имя|дадим\s+(?:ему\s+)?имя|готов(?:ым\s+именем|ое\s+имя|ого\s+имени)|имя\s+(?:появится|придумается|выберется)|бот\s+(?:сам\s+)?(?:выберет|придумает|назовёт|назовет|даст)/iu, reason: 'since the name choice the bot only offers names (the player taps one or types their own): it no longer picks the name' },
  { id: 'read-receipt', re: /прочита|прочёл|не\s+ответил/iu, reason: 'the bot cannot see whether a message was read' },
  { id: 'trademark', re: /lineage/iu, reason: 'third-party trademark (see the bot brief)' },
  { id: 'pressure', warn: true, re: /срочно|скорее|не\s+упусти|последний\s+шанс|пока\s+не\s+поздно/iu, reason: 'pressure wording: the concept\'s bot writes rarely and calmly' },
];

const EMOJI_RE = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|️|⃣/u;
const PLAIN = (v) => typeof v === 'string' && v.trim() !== '';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function loadJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`${path}: ${e.message}`);
  }
}

/** The languages that have an overlay of messages.json (`messages.<lang>.json`: a partial copy with the keys of the flow, language.mjs); Russian is messages.json itself. */
export const OVERLAY_LANGUAGES = ['en'];

/**
 * Reads the three data files of `dir`, and the overlays of messages.json that exist (`translations.en` = messages.en.json; the key is absent when there is none).
 * A file that is not JSON throws, naming the file.
 */
export function loadEngagementData(dir = DEFAULT_DATA_DIR) {
  const data = {
    messages: loadJson(join(dir, 'messages.json')),
    rules: loadJson(join(dir, 'rules.json')),
    names: loadJson(join(dir, 'names.json')),
  };
  for (const lang of OVERLAY_LANGUAGES) {
    const file = join(dir, `messages.${lang}.json`);
    if (existsSync(file)) (data.translations ??= {})[lang] = loadJson(file);
  }
  return data;
}

/** The `Name` of every NPC in a location-data.json (the LocationSync source). */
export function loadNpcNames(path = DEFAULT_LOCATION_DATA) {
  return loadJson(path).Npcs.map((n) => n.Name);
}

/** The lowercase name tokens of NPC names: "Toll-Master Varg" -> toll, master, varg. */
export function npcNameTokens(names) {
  const tokens = new Set();
  for (const name of names) for (const t of String(name).split(/[^A-Za-z]+/)) if (t.length >= 3 && !NPC_TOKEN_IGNORE.has(t.toLowerCase())) tokens.add(t.toLowerCase());
  return tokens;
}

// --- HTML ---------------------------------------------------------------------------------------------------------------------------------

/** HTML limited to <b> and <i>, balanced, no bare "<" or "&": texts.mjs' syntax check plus the narrower tag set of these messages. */
function checkHtml(text, label, errors) {
  checkHtmlSyntax(text, label, errors);
  const rest = text.replace(/<\/?(?:b|i)>/g, '');
  for (const m of rest.matchAll(/<\/?([a-zA-Z][\w-]*)[^>]*>/g)) errors.push(`${label}: tag <${m[1]}> is not allowed (only <b> and <i>, no attributes)`);
}

// --- messages -----------------------------------------------------------------------------------------------------------------------------

/** What a `{slot}` placeholder is: the validator and the bot's renderer (engagement.mjs) must agree on it, so there is one pattern. */
export const SLOT_RE = /\{(\w+)\}/g;

function slotsUsed(text) {
  const used = new Set();
  for (const m of text.matchAll(SLOT_RE)) used.add(m[1]);
  return used;
}

function render(text) {
  return text.replace(SLOT_RE, (_, name) => SLOT_SAMPLES[name] ?? 'XXXXXXXXXX');
}

function groupsOf(kind) {
  return ['texts', ...(EXTRA_GROUPS[kind] ?? [])];
}

function applies(entry, kind, group, listedSlots) {
  if (entry.kinds && !entry.kinds.includes(kind)) return false;
  if (entry.groups && !entry.groups.includes(group)) return false;
  if (entry.except && entry.except.kind === kind && entry.except.group === group) return false;
  if (entry.id === 'gold' && listedSlots.includes('gold')) return false;
  return true;
}

function validateMessages(messages, rules, errors, warnings, counts) {
  if (!isObj(messages)) { errors.push('messages.json: not an object'); return; }
  for (const key of Object.keys(messages)) if (![...KINDS, 'buttons'].includes(key)) errors.push(`messages.${key}: unknown key (kinds: ${KINDS.join(', ')}, buttons)`);

  const buttons = messages.buttons;
  if (!isObj(buttons)) errors.push('messages.buttons: missing or not an object');
  else {
    for (const key of Object.keys(buttons)) if (!BUTTONS.includes(key) && !OPTIONAL_BUTTONS.includes(key)) errors.push(`messages.buttons.${key}: unknown button`);
    const seen = new Set();
    for (const name of [...BUTTONS, ...OPTIONAL_BUTTONS]) {
      const label = buttons[name];
      const where = `messages.buttons.${name}`;
      if (label === undefined && OPTIONAL_BUTTONS.includes(name)) continue;
      if (!PLAIN(label)) { errors.push(`${where}: missing or empty`); continue; }
      const max = name === 'allow' || name === 'openBot' ? LIMITS.canvasButton : LIMITS.button;
      if (label.length > max) errors.push(`${where}: ${label.length} characters, limit ${max}`);
      if (/[<>&]/.test(label)) errors.push(`${where}: a button label is plain text (no "<", ">", "&")`);
      if (EMOJI_RE.test(label)) errors.push(`${where}: emoji`);
      if (seen.has(label)) errors.push(`${where}: label "${label}" is used by another button`);
      seen.add(label);
    }
  }

  const capHours = rules && isObj(rules) ? rules.dailyCapHours : undefined;
  for (const kind of KINDS) {
    const entry = messages[kind];
    if (entry === undefined) { errors.push(`messages.${kind}: missing`); continue; }
    if (!isObj(entry)) { errors.push(`messages.${kind}: not an object`); continue; }
    const allowedKeys = ['slots', ...groupsOf(kind)];
    for (const key of Object.keys(entry)) if (!allowedKeys.includes(key)) errors.push(`messages.${kind}.${key}: unknown key (allowed: ${allowedKeys.join(', ')})`);

    const slots = entry.slots;
    let listed = [];
    if (!Array.isArray(slots)) errors.push(`messages.${kind}.slots: missing or not an array`);
    else {
      listed = slots.filter((s) => typeof s === 'string');
      if (listed.length !== slots.length) errors.push(`messages.${kind}.slots: every slot is a string`);
      if (new Set(listed).size !== listed.length) errors.push(`messages.${kind}.slots: a slot is listed twice`);
      for (const s of listed) if (!SLOT_REGISTRY.includes(s)) errors.push(`messages.${kind}.slots: "${s}" is not in the registry (${SLOT_REGISTRY.join(', ')}); ask the lead for a new slot`);
    }

    const usedInKind = new Set();
    let longest = 0;
    let total = 0;
    const limit = CANVAS_KINDS.includes(kind) ? LIMITS.banner : LIMITS.text;
    for (const group of groupsOf(kind)) {
      const texts = entry[group];
      const groupName = `messages.${kind}.${group}`;
      if (texts === undefined) {
        if (group === 'texts') errors.push(`${groupName}: missing`);
        else warnings.push(`${groupName}: absent (optional: used only when the server checked its condition at send time)`);
        continue;
      }
      if (!Array.isArray(texts) || texts.length === 0) { errors.push(`${groupName}: missing, not an array or empty`); continue; }
      const seenTexts = new Set();
      texts.forEach((text, i) => {
        const label = `${groupName}[${i}]`;
        if (!PLAIN(text)) { errors.push(`${label}: not a non-empty string`); return; }
        total++;
        if (seenTexts.has(text)) errors.push(`${label}: the same text twice`);
        seenTexts.add(text);

        // slots
        const used = slotsUsed(text);
        for (const s of used) {
          usedInKind.add(s);
          if (!SLOT_REGISTRY.includes(s)) errors.push(`${label}: {${s}} is not in the slot registry`);
          else if (!listed.includes(s)) errors.push(`${label}: {${s}} is not listed in messages.${kind}.slots`);
        }
        if (/[{}]/.test(text.replace(SLOT_RE, ''))) errors.push(`${label}: a stray "{" or "}" (a placeholder is {name} with a name of letters)`);

        // html, emoji, length
        checkHtml(text, label, errors);
        if (EMOJI_RE.test(text)) errors.push(`${label}: emoji`);
        const rendered = render(text);
        longest = Math.max(longest, text.length);
        if (text.length > limit) errors.push(`${label}: ${text.length} characters, limit ${limit}`);
        if (rendered.length > limit) errors.push(`${label}: ${rendered.length} characters with the longest slot values, limit ${limit}`);
        if (rendered.length > LIMITS.telegram) errors.push(`${label}: ${rendered.length} characters with the longest slot values, Telegram's limit is ${LIMITS.telegram}`);

        // commands and Latin words
        const bare = text.replace(SLOT_RE, ' ').replace(/<\/?(?:b|i)>/g, ' ').replace(/&(?:[a-z]+|#\d+);/gi, ' ');
        for (const m of bare.matchAll(/\/([a-z_]+)/g)) if (!HANDLED_COMMANDS.includes(m[1])) errors.push(`${label}: command /${m[1]} is not one of ${HANDLED_COMMANDS.join(', ')}`);
        for (const m of bare.replace(/\/[a-z_]+/g, ' ').matchAll(/[A-Za-z]+/g)) {
          if (!LATIN_ALLOWED.includes(m[0])) errors.push(`${label}: Latin word "${m[0]}" (game names stay out of the texts; the product name and the platform are the only Latin words)`);
        }

        // the honesty table
        for (const claim of FORBIDDEN_CLAIMS) {
          if (!applies(claim, kind, group, listed)) continue;
          const hit = claim.re.exec(withoutFacts(text, kind, claim.allow));
          if (hit) (claim.warn ? warnings : errors).push(`${label}: "${hit[0]}" (${claim.id}: ${claim.reason})`);
        }

        // texts that promise a cap must match the rule
        if (/раза\s+в\s+сутки/i.test(text) && capHours !== undefined && capHours !== 24) errors.push(`${label}: promises "раза в сутки" but rules.dailyCapHours is ${capHours}`);
      });
    }

    for (const s of listed) if (SLOT_REGISTRY.includes(s) && !usedInKind.has(s)) errors.push(`messages.${kind}.slots: "${s}" is listed but no text of the kind uses it`);
    const min = MIN_VARIANTS[kind];
    if (Array.isArray(entry.texts) && entry.texts.length < min) warnings.push(`messages.${kind}.texts: ${entry.texts.length} variant(s), ${min} planned (the bot rotates variants by player id)`);
    counts[`messages.${kind}`] = `${total} text(s), longest ${longest}/${limit}`;
  }

  // texts that point at a button or a command must point at the real one
  const mention = (kind, needle, what, ignoreCase = false) => {
    const texts = messages[kind]?.texts;
    if (!Array.isArray(texts)) return;
    texts.forEach((t, i) => { if (typeof t === 'string' && needle && !(ignoreCase ? t.toLowerCase() : t).includes(needle)) errors.push(`messages.${kind}.texts[${i}]: must mention ${what}`); });
  };
  if (isObj(buttons)) {
    if (PLAIN(buttons.create)) mention('nudge', `«${buttons.create}»`, `the button «${buttons.create}» (messages.buttons.create)`);
    if (PLAIN(buttons.mute)) mention('unmuteDone', `«${buttons.mute}»`, `the button «${buttons.mute}» (messages.buttons.mute)`);
  }
  mention('muteDone', '/notify', 'the /notify command');
  // The four name texts are the caption of the name picture (or, in the text fallback, of the prompt with the names as buttons). Whichever it is, the buttons are
  // right under it, so no text has to point at them ("ниже" is no longer required); what each text must still do is tell the player what to do: choose or type.
  for (const kind of NAME_KINDS) {
    messages[kind]?.texts?.forEach?.((t, i) => {
      if (typeof t === 'string' && !NAME_ACTION_RE.test(t)) errors.push(`messages.${kind}.texts[${i}]: must tell the player what to do: choose ("выбери", "нажми") or type a name ("введи", "напиши")`);
    });
  }
  // nameInvalid states the game's name rule: its words, and its two limits as digits that are the ones of SERVER_NAME_RE (the server's CharacterService.IsValidName),
  // so a changed rule fails here instead of misleading the player. names.json's limits are the generator's and play no part in it.
  mention('nameInvalid', 'латин', 'the Latin letters of the name rule');
  mention('nameInvalid', 'цифр', 'the digits of the name rule');
  mention('nameInvalid', 'подчёрк', 'the underscore of the name rule');
  const invalidTexts = messages.nameInvalid?.texts;
  if (Array.isArray(invalidTexts)) {
    const limits = [['minimum', String(SERVER_NAME_LIMITS.min)], ['maximum', String(SERVER_NAME_LIMITS.max)]];
    invalidTexts.forEach((text, i) => {
      if (typeof text !== 'string') return;
      const label = `messages.nameInvalid.texts[${i}]`;
      const numbers = [...text.matchAll(/\d+/g)].map((m) => m[0]);
      for (const [what, value] of limits) if (!numbers.includes(value)) errors.push(`${label}: must state the ${what} length of SERVER_NAME_RE (${value}) as digits`);
      for (const n of numbers) if (!limits.some(([, value]) => value === n)) errors.push(`${label}: the number ${n} is neither the minimum (${SERVER_NAME_LIMITS.min}) nor the maximum (${SERVER_NAME_LIMITS.max}) length of SERVER_NAME_RE`);
    });
  }
}

// --- rules --------------------------------------------------------------------------------------------------------------------------------

const RULE_SHAPE = {
  sendWindow: { fromHour: { int: true, min: 0, max: 23 }, toHour: { int: true, min: 1, max: 24 }, utcOffsetMinutes: { int: true, min: -720, max: 840 } },
  nudge: { afterHours: { min: 0.5, max: 168 } },
  dailyCapHours: { min: 1, max: 168 },
  reaction: { windowHours: { min: 1, max: 72 } },
  ignored: { backoffHours: { min: 1, max: 720 }, quietAfter: { int: true, min: 1, max: 10 } },
  story: { minAwayHours: { min: 1, max: 168 }, minKills: { int: true, min: 1, max: 1000 } },
  events: { dropAfterHours: { min: 1, max: 72 } },
  banner: { afterMinutes: { min: 0, max: 60 }, afterFirstLevelUp: { bool: true } },
};

function checkLeaf(value, spec, where, errors) {
  if (spec.bool) { if (typeof value !== 'boolean') errors.push(`${where}: must be true or false`); return; }
  if (typeof value !== 'number' || !Number.isFinite(value)) { errors.push(`${where}: must be a number`); return; }
  if (spec.int && !Number.isInteger(value)) errors.push(`${where}: must be a whole number`);
  if (value < spec.min || value > spec.max) errors.push(`${where}: ${value} is outside ${spec.min}..${spec.max}`);
}

function validateRules(rules, errors, warnings, counts) {
  if (!isObj(rules)) { errors.push('rules.json: not an object'); return; }
  for (const key of Object.keys(rules)) if (!(key in RULE_SHAPE)) errors.push(`rules.${key}: unknown key`);
  for (const [key, spec] of Object.entries(RULE_SHAPE)) {
    const value = rules[key];
    if (value === undefined) { errors.push(`rules.${key}: missing`); continue; }
    if ('min' in spec || 'bool' in spec || 'int' in spec) { checkLeaf(value, spec, `rules.${key}`, errors); continue; }
    if (!isObj(value)) { errors.push(`rules.${key}: not an object`); continue; }
    for (const k of Object.keys(value)) if (!(k in spec)) errors.push(`rules.${key}.${k}: unknown key`);
    for (const [k, leaf] of Object.entries(spec)) {
      if (value[k] === undefined) errors.push(`rules.${key}.${k}: missing`);
      else checkLeaf(value[k], leaf, `rules.${key}.${k}`, errors);
    }
  }
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const w = rules.sendWindow;
  if (isObj(w) && num(w.fromHour) && num(w.toHour)) {
    if (w.toHour <= w.fromHour) errors.push('rules.sendWindow: toHour must be later than fromHour');
    else {
      if (w.toHour - w.fromHour < 4) warnings.push(`rules.sendWindow: only ${w.toHour - w.fromHour} hours long`);
      const closed = 24 - (w.toHour - w.fromHour);
      const drop = rules.events?.dropAfterHours;
      if (num(drop) && drop < closed) errors.push(`rules.events.dropAfterHours (${drop}) is shorter than the ${closed} hours the window is closed: an event right after closing time would always be dropped before the next window`);
    }
  }
  if (isObj(w) && num(w.utcOffsetMinutes) && w.utcOffsetMinutes % 15 !== 0) errors.push('rules.sendWindow.utcOffsetMinutes: a real zone is a multiple of 15 minutes');
  const cap = rules.dailyCapHours;
  const backoff = rules.ignored?.backoffHours;
  const reaction = rules.reaction?.windowHours;
  if (num(cap) && num(backoff) && backoff < cap) errors.push(`rules.ignored.backoffHours (${backoff}) is shorter than rules.dailyCapHours (${cap}): the back-off would change nothing`);
  if (num(cap) && num(reaction) && reaction > cap) errors.push(`rules.reaction.windowHours (${reaction}) is longer than rules.dailyCapHours (${cap}): a reaction could not be told from the next message`);
  counts.rules = `${Object.keys(rules).length} rule groups`;
}

// --- names --------------------------------------------------------------------------------------------------------------------------------

const NAME_KEYS = ['stems', 'endings', 'variantEndings', 'stoplist', 'minLength', 'maxLength', 'maxAttempts', 'tailDigits', 'stoplistSubstringMinLength'];
/** At least this many variant endings: the name choice needs a second free variant of the player's name even when several are taken. */
const MIN_VARIANT_ENDINGS = 10;
const SERVER_NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
/**
 * The two numbers of the GAME's name rule, read out of SERVER_NAME_RE itself (never retyped): what the nameInvalid texts tell the player. They are not names.json's
 * minLength / maxLength, which only bound the generated names and the variant endings.
 */
export const SERVER_NAME_LIMITS = (() => {
  const m = /\{(\d+),(\d+)\}/.exec(SERVER_NAME_RE.source);
  if (!m) throw new Error('SERVER_NAME_RE has no {min,max} quantifier: engagementData.mjs cannot tell which limits nameInvalid must state');
  return { min: Number(m[1]), max: Number(m[2]) };
})();

function validateNames(names, npcNames, errors, warnings, counts) {
  if (!isObj(names)) { errors.push('names.json: not an object'); return; }
  for (const key of Object.keys(names)) if (!NAME_KEYS.includes(key)) errors.push(`names.${key}: unknown key`);

  const intField = (key, min, max, optional) => {
    const v = names[key];
    if (v === undefined) { if (!optional) errors.push(`names.${key}: missing`); return undefined; }
    if (!Number.isInteger(v) || v < min || v > max) { errors.push(`names.${key}: must be a whole number in ${min}..${max}`); return undefined; }
    return v;
  };
  const minLength = intField('minLength', 3, 16);
  const maxLength = intField('maxLength', 3, 16);
  intField('maxAttempts', 1, 20);
  const tailDigits = intField('tailDigits', 1, 4, true) ?? 2;
  // A stoplisted word of at least this many letters is also refused INSIDE a name (a shorter one, like "rat", only as a whole name). The one number of
  // that rule: the server reads it from the same file (no copy of it in code).
  const innerStopLength = intField('stoplistSubstringMinLength', 3, 16);
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) errors.push('names: minLength is greater than maxLength');

  const strList = (key, valid, what) => {
    const list = names[key];
    if (!Array.isArray(list) || list.length === 0) { errors.push(`names.${key}: missing, not an array or empty`); return []; }
    const seen = new Set();
    const good = [];
    list.forEach((s, i) => {
      if (typeof s !== 'string' || !valid.test(s)) { errors.push(`names.${key}[${i}]: ${JSON.stringify(s)} is not ${what}`); return; }
      if (seen.has(s.toLowerCase())) errors.push(`names.${key}[${i}]: "${s}" listed twice`);
      seen.add(s.toLowerCase());
      good.push(s);
    });
    return good;
  };
  const stems = strList('stems', /^[A-Z][a-z]+$/, 'a capitalised Latin word');
  const endings = strList('endings', /^[a-z]+$/, 'a lowercase Latin word');
  const stoplist = strList('stoplist', /^[a-z]+$/, 'a lowercase Latin word');
  // The endings appended to the player's own name ("Maksim" + "or"): short, lowercase, and not a word of the stoplist. strList also refuses a repeat (ignoring case).
  const variantEndings = strList('variantEndings', /^[a-z]{1,4}$/, 'a lowercase Latin word of 1 to 4 letters');
  if (variantEndings.length > 0 && variantEndings.length < MIN_VARIANT_ENDINGS) errors.push(`names.variantEndings: ${variantEndings.length} endings, at least ${MIN_VARIANT_ENDINGS} are needed`);
  if (stems.length < 30) warnings.push(`names.stems: ${stems.length} stems, about 40 planned`);
  if (endings.length < 20) warnings.push(`names.endings: ${endings.length} endings, about 24 planned`);

  const stopSet = new Set(stoplist);
  const stopLong = innerStopLength === undefined ? [] : stoplist.filter((t) => t.length >= innerStopLength);
  const seenNames = new Map();
  let shortest = Infinity;
  let longest = 0;
  let combos = 0;
  for (const stem of stems) {
    for (const ending of endings) {
      const name = stem + ending;
      const lower = name.toLowerCase();
      combos++;
      shortest = Math.min(shortest, name.length);
      longest = Math.max(longest, name.length);
      if (!SERVER_NAME_RE.test(name)) errors.push(`names: ${name} breaks the server rule [A-Za-z0-9_]{3,16}`);
      if (minLength !== undefined && name.length < minLength) errors.push(`names: ${name} is shorter than minLength ${minLength}`);
      if (maxLength !== undefined && name.length > maxLength) errors.push(`names: ${name} is longer than maxLength ${maxLength}`);
      if (seenNames.has(lower)) errors.push(`names: ${name} is made twice (${seenNames.get(lower)})`);
      else seenNames.set(lower, `${stem}+${ending}`);
      if (stopSet.has(lower)) errors.push(`names: ${name} is on the stoplist`);
      for (const token of stopLong) if (lower.includes(token) && token !== lower) errors.push(`names: ${name} contains the stoplisted ${token}`);
      for (const bad of BAD_SUBSTRINGS) if (lower.includes(bad)) errors.push(`names: ${name} contains "${bad}"`);
    }
  }
  if (combos > 0 && (shortest < 4 || longest > 9)) warnings.push(`names: lengths ${shortest}..${longest}, classic names of 4 to 9 letters were planned`);
  if (maxLength !== undefined && combos > 0 && longest + tailDigits > maxLength) errors.push(`names: the longest name (${longest}) plus a ${tailDigits}-digit tail exceeds maxLength ${maxLength}`);

  for (const ending of variantEndings) {
    if (stopSet.has(ending)) errors.push(`names.variantEndings: "${ending}" is also a stoplisted word`);
    if (minLength !== undefined && maxLength !== undefined && ending.length > maxLength - minLength) errors.push(`names.variantEndings: "${ending}" leaves no room for a name of minLength ${minLength} within maxLength ${maxLength}`);
    for (const base of TYPICAL_NAMES) {
      const made = (base + ending).toLowerCase();
      for (const bad of BAD_SUBSTRINGS) if (made.includes(bad) && !base.toLowerCase().includes(bad)) errors.push(`names.variantEndings: "${ending}" turns the typical name ${base} into ${base}${ending}, which contains "${bad}"`);
    }
  }

  if (Array.isArray(npcNames)) {
    for (const token of npcNameTokens(npcNames)) if (!stopSet.has(token)) errors.push(`names.stoplist: misses "${token}" (a token of an NPC, boss or vendor name in the location data)`);
  }
  counts.names = `${stems.length} stems x ${endings.length} endings = ${combos} names (${combos > 0 ? `${shortest}..${longest}` : '-'} letters), stoplist ${stoplist.length}`;
  counts.variantEndings = `${variantEndings.length} endings, longest ${Math.max(0, ...variantEndings.map((e) => e.length))} letters, checked against ${TYPICAL_NAMES.length} typical names`;
}

// --- the overlays of messages.json --------------------------------------------------------------------------------------------------------

const CYRILLIC_RE = /[\u0400-\u04FF]/;

/**
 * Checks the overlays of messages.json (`data.translations.<lang>`, the file messages.<lang>.json) against the Russian `data.messages`. An overlay is a PARTIAL copy of
 * the structure: a kind or a button that is missing is only a warning (the bot uses the Russian one, key by key), but a key that messages.json does not have, a slot list
 * that differs from the Russian one, a broken text, a label that is not plain, a digit outside the name rule or Cyrillic letters in a text that goes under another
 * language's picture are errors. Only LOCAL_KINDS and LOCAL_BUTTONS are read by the bot (language.mjs); any other key is a warning ("not used"). The Russian honesty
 * table (forbidden claims, Latin words, the Russian name-rule words) is Russian regular expressions and does not apply to another language.
 * @returns {{errors: string[], warnings: string[], counts: Record<string, string>}}
 */
export function validateTranslations(data) {
  const errors = [];
  const warnings = [];
  const counts = {};
  const translations = data?.translations;
  if (translations === undefined) return { errors, warnings, counts };
  if (!isObj(translations)) return { errors: ['translations: not an object'], warnings, counts };
  const base = data.messages;
  for (const [lang, overlay] of Object.entries(translations)) {
    const file = `messages.${lang}.json`;
    if (!isObj(overlay)) { errors.push(`${file}: not an object`); continue; }
    if (!isObj(base)) continue; // messages.json itself is reported by validateMessages
    for (const key of Object.keys(overlay)) {
      if (key === 'buttons' || LOCAL_KINDS.includes(key)) continue;
      if (KINDS.includes(key)) warnings.push(`${file}: "${key}" is not used (only ${LOCAL_KINDS.join(', ')} and the buttons ${LOCAL_BUTTONS.join(', ')} are localized)`);
      else errors.push(`${file}: "${key}" is not a key of messages.json`);
    }

    for (const kind of LOCAL_KINDS) {
      const entry = overlay[kind];
      const where = `messages.${lang}.${kind}`;
      if (entry === undefined) { warnings.push(`${file}: "${kind}" is missing: the Russian texts are used`); continue; }
      if (!isObj(entry)) { errors.push(`${where}: not an object`); continue; }
      for (const key of Object.keys(entry)) if (key !== 'slots' && key !== 'texts') errors.push(`${where}.${key}: unknown key (allowed: slots, texts)`);
      const baseSlots = Array.isArray(base[kind]?.slots) ? base[kind].slots : [];
      if (entry.slots !== undefined && JSON.stringify(entry.slots) !== JSON.stringify(baseSlots)) errors.push(`${where}.slots: must be the Russian list ${JSON.stringify(baseSlots)}`);
      if (!Array.isArray(entry.texts) || entry.texts.length === 0) { errors.push(`${where}.texts: missing, not an array or empty`); continue; }
      const seen = new Set();
      let longest = 0;
      entry.texts.forEach((text, i) => {
        const label = `${where}.texts[${i}]`;
        if (!PLAIN(text)) { errors.push(`${label}: not a non-empty string`); return; }
        if (seen.has(text)) errors.push(`${label}: the same text twice`);
        seen.add(text);
        for (const s of slotsUsed(text)) if (!baseSlots.includes(s)) errors.push(`${label}: {${s}} is not listed in messages.${kind}.slots`);
        if (/[{}]/.test(text.replace(SLOT_RE, ''))) errors.push(`${label}: a stray "{" or "}" (a placeholder is {name} with a name of letters)`);
        checkHtml(text, label, errors);
        if (EMOJI_RE.test(text)) errors.push(`${label}: emoji`);
        if (CYRILLIC_RE.test(text)) errors.push(`${label}: Cyrillic letters in a ${lang} text (a picture and its caption are in one language)`);
        longest = Math.max(longest, text.length);
        if (text.length > LIMITS.text) errors.push(`${label}: ${text.length} characters, limit ${LIMITS.text}`);
        if (render(text).length > LIMITS.text) errors.push(`${label}: ${render(text).length} characters with the longest slot values, limit ${LIMITS.text}`);
        if (kind !== 'nameInvalid' && /\d/.test(text)) errors.push(`${label}: digits are only for the name rule, in nameInvalid`);
      });
      if (kind === 'nameInvalid') {
        // the same rule as the Russian texts: the two limits of the game's name rule as digits, and no other number
        const limits = [['minimum', String(SERVER_NAME_LIMITS.min)], ['maximum', String(SERVER_NAME_LIMITS.max)]];
        entry.texts.forEach((text, i) => {
          if (!PLAIN(text)) return;
          const label = `${where}.texts[${i}]`;
          const numbers = [...text.matchAll(/\d+/g)].map((m) => m[0]);
          for (const [what, value] of limits) if (!numbers.includes(value)) errors.push(`${label}: must state the ${what} length of SERVER_NAME_RE (${value}) as digits`);
          for (const n of numbers) if (!limits.some(([, value]) => value === n)) errors.push(`${label}: the number ${n} is neither the minimum (${SERVER_NAME_LIMITS.min}) nor the maximum (${SERVER_NAME_LIMITS.max}) length of SERVER_NAME_RE`);
        });
      }
      counts[where] = `${entry.texts.length} text(s), longest ${longest}/${LIMITS.text}`;
    }

    const labels = overlay.buttons;
    const whereButtons = `messages.${lang}.buttons`;
    if (labels === undefined) warnings.push(`${file}: "buttons" is missing: the Russian labels are used`);
    else if (!isObj(labels)) errors.push(`${whereButtons}: not an object`);
    else {
      for (const key of Object.keys(labels)) {
        if (![...BUTTONS, ...OPTIONAL_BUTTONS].includes(key)) errors.push(`${whereButtons}.${key}: unknown button`);
        else if (!LOCAL_BUTTONS.includes(key)) warnings.push(`${file}: the button "${key}" is not used (only ${LOCAL_BUTTONS.join(', ')} are localized)`);
      }
      const merged = isObj(base.buttons) ? { ...base.buttons } : {};
      for (const key of LOCAL_BUTTONS) {
        const label = labels[key];
        const where = `${whereButtons}.${key}`;
        if (label === undefined) { warnings.push(`${file}: the button "${key}" is missing: the Russian label is used`); continue; }
        if (!PLAIN(label)) { errors.push(`${where}: missing or empty`); continue; }
        if (label.length > LIMITS.button) errors.push(`${where}: ${label.length} characters, limit ${LIMITS.button}`);
        if (/[<>&]/.test(label)) errors.push(`${where}: a button label is plain text (no "<", ">", "&")`);
        if (EMOJI_RE.test(label)) errors.push(`${where}: emoji`);
        if (CYRILLIC_RE.test(label)) errors.push(`${where}: Cyrillic letters in a ${lang} label (a picture and its buttons are in one language)`);
        merged[key] = label;
      }
      for (const key of LOCAL_BUTTONS) {
        const label = labels[key];
        if (PLAIN(label) && Object.entries(merged).some(([other, value]) => other !== key && value === label)) errors.push(`${whereButtons}.${key}: label "${label}" is used by another button`);
      }
      counts[whereButtons] = `${LOCAL_BUTTONS.filter((k) => PLAIN(labels[k])).length}/${LOCAL_BUTTONS.length} labels`;
    }
  }
  return { errors, warnings, counts };
}

// --- the whole check ----------------------------------------------------------------------------------------------------------------------

/**
 * @param {{messages: object, rules: object, names: object}} data the three parsed files
 * @param {{npcNames?: string[]}} [opts] the NPC names of the location data (also checks that the name stoplist covers them)
 * @returns {{errors: string[], warnings: string[], counts: Record<string, string>}}
 */
export function validateEngagementData(data, opts = {}) {
  const errors = [];
  const warnings = [];
  const counts = {};
  if (!isObj(data)) return { errors: ['data: not an object'], warnings, counts };
  validateMessages(data.messages, data.rules, errors, warnings, counts);
  validateRules(data.rules, errors, warnings, counts);
  validateNames(data.names, opts.npcNames, errors, warnings, counts);
  const translated = validateTranslations(data);
  errors.push(...translated.errors);
  warnings.push(...translated.warnings);
  Object.assign(counts, translated.counts);
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)], counts };
}

// --- the command line ---------------------------------------------------------------------------------------------------------------------

function main(argv) {
  const args = argv.slice(2);
  let dir = DEFAULT_DATA_DIR;
  let location = DEFAULT_LOCATION_DATA;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--location') location = resolve(args[++i] ?? '');
    else if (args[i] === '--no-location') location = null;
    else dir = resolve(args[i]);
  }
  const data = loadEngagementData(dir);
  const npcNames = location && existsSync(location) ? loadNpcNames(location) : undefined;
  const { errors, warnings, counts } = validateEngagementData(data, { npcNames });
  console.log(`engagement data: ${dir}${npcNames ? '' : ' (no location data: the stoplist is not cross-checked)'}`);
  for (const [key, value] of Object.entries(counts)) console.log(`  ${key}: ${value}`);
  for (const w of warnings) console.log(`warning: ${w}`);
  for (const e of errors) console.log(`error: ${e}`);
  console.log(`${errors.length} error(s), ${warnings.length} warning(s)`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
