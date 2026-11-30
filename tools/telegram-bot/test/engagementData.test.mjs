// The committed engagement data (messages, rules, names) passes the offline honesty check, and every check class of the validator
// fails on a text built to break it. node --test; no Telegram, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DATA_DIR, DEFAULT_LOCATION_DATA, FORBIDDEN_CLAIMS, KINDS, MIN_VARIANTS, NAME_KINDS, BUTTONS, OPTIONAL_BUTTONS, OVERLAY_LANGUAGES, SERVER_NAME_LIMITS, SLOT_REGISTRY, TYPICAL_NAMES,
  loadEngagementData, loadNpcNames, npcNameTokens, validateEngagementData,
} from '../engagementData.mjs';

const SCRIPT = fileURLToPath(new URL('../engagementData.mjs', import.meta.url));
const npcNames = existsSync(DEFAULT_LOCATION_DATA) ? loadNpcNames() : undefined;
const fresh = () => structuredClone(loadEngagementData(DEFAULT_DATA_DIR));
const check = (data) => validateEngagementData(data, { npcNames });
/** Asserts the result has an error containing `part`. */
const fails = (data, part) => {
  const r = check(data);
  assert.ok(r.errors.some((e) => e.includes(part)), `expected an error containing "${part}", got:\n${r.errors.join('\n') || '(no errors)'}`);
  return r;
};

// --- the committed files ------------------------------------------------------------------------------------------------------------------

test('the committed data validates with no errors and no warnings', () => {
  const r = check(fresh());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  for (const kind of KINDS) assert.ok(r.counts[`messages.${kind}`], `counts for ${kind}`);
  assert.match(r.counts.names, /960 names/);
});

test('the name stoplist covers every NPC, boss and vendor name of the location data', { skip: !npcNames && 'no location-data.json in this checkout' }, () => {
  const stop = new Set(loadEngagementData(DEFAULT_DATA_DIR).names.stoplist);
  const missing = [...npcNameTokens(npcNames)].filter((t) => !stop.has(t));
  assert.deepEqual(missing, []);
});

test('the banner strings fit the thin strip and every button label the bot needs is there (the mute label is optional)', () => {
  const { messages } = fresh();
  for (const t of messages.banner.texts) assert.ok(t.length <= 110, t);
  const keys = Object.keys(messages.buttons);
  for (const name of BUTTONS) assert.ok(keys.includes(name), `messages.buttons.${name}`);
  for (const key of keys) assert.ok([...BUTTONS, ...OPTIONAL_BUTTONS].includes(key), `messages.buttons.${key} is not a known button`);
  assert.deepEqual(OPTIONAL_BUTTONS, ['mute'], 'the one label that may be missing');
});

// --- shapes -------------------------------------------------------------------------------------------------------------------------------

test('shape: a missing kind, an unknown kind, an unknown key, empty texts, a missing button', () => {
  let d = fresh(); delete d.messages.killed; fails(d, 'messages.killed: missing');
  d = fresh(); d.messages.surprise = { slots: [], texts: ['x'] }; fails(d, 'messages.surprise: unknown key');
  d = fresh(); d.messages.nudge.extra = []; fails(d, 'messages.nudge.extra: unknown key');
  d = fresh(); d.messages.nudge.liveTexts = ['x']; fails(d, 'messages.nudge.liveTexts: unknown key');
  d = fresh(); d.messages.killed.texts = []; fails(d, 'messages.killed.texts: missing, not an array or empty');
  d = fresh(); d.messages.killed.texts[0] = '   '; fails(d, 'messages.killed.texts[0]: not a non-empty string');
  d = fresh(); d.messages.killed.texts[1] = d.messages.killed.texts[0]; fails(d, 'the same text twice');
  d = fresh(); delete d.messages.buttons.allow; fails(d, 'messages.buttons.allow: missing');
  d = fresh(); d.messages.buttons.shout = 'x'; fails(d, 'messages.buttons.shout: unknown button');
  d = fresh(); delete d.messages.buttons; fails(d, 'messages.buttons: missing');
  d = fresh(); delete d.names; fails(d, 'names.json: not an object');
});

// --- slots --------------------------------------------------------------------------------------------------------------------------------

test('slots: unlisted, outside the registry, listed but unused, stray braces', () => {
  let d = fresh(); d.messages.killed.texts[0] += ' {kills}'; fails(d, '{kills} is not listed in messages.killed.slots');
  d = fresh(); d.messages.killed.texts[0] += ' {zone}'; fails(d, '{zone} is not in the slot registry');
  d = fresh(); d.messages.killed.slots.push('zone'); fails(d, '"zone" is not in the registry');
  d = fresh(); d.messages.killed.slots.push('gold'); fails(d, '"gold" is listed but no text of the kind uses it');
  d = fresh(); d.messages.killed.slots.push('hero'); fails(d, 'a slot is listed twice');
  d = fresh(); d.messages.killed.texts[0] += ' {hero'; fails(d, 'a stray "{" or "}"');
  d = fresh(); d.messages.killed.texts[0] += ' {}'; fails(d, 'a stray "{" or "}"');
  assert.ok(SLOT_REGISTRY.includes('skill'));
});

// --- html, emoji, length ------------------------------------------------------------------------------------------------------------------

test('html: only <b> and <i>, balanced, no bare "<" or "&"', () => {
  let d = fresh(); d.messages.killed.texts[0] = '<u>{hero}</u> погиб.'; fails(d, 'tag <u> is not allowed');
  d = fresh(); d.messages.killed.texts[0] = '<b class="x">{hero}</b> погиб.'; fails(d, 'tag <b> is not allowed');
  d = fresh(); d.messages.killed.texts[0] = '<a href="x">{hero}</a> погиб.'; fails(d, 'is not allowed');
  d = fresh(); d.messages.killed.texts[0] = '<b>{hero} погиб.'; fails(d, 'unclosed <b>');
  d = fresh(); d.messages.killed.texts[0] = '<b>{hero}</i> погиб.'; fails(d, 'does not match');
  d = fresh(); d.messages.killed.texts[0] = '{hero} & дальше.'; fails(d, 'a bare "&"');
  d = fresh(); d.messages.killed.texts[0] = '{hero} < дальше.'; fails(d, 'a bare "<"');
  d = fresh(); d.messages.killed.texts[0] = '<b>{hero}</b> &amp; дальше.'; assert.deepEqual(check(d).errors, []);
});

test('emoji: none in a text or a button', () => {
  let d = fresh(); d.messages.killed.texts[0] += ' \u{1F602}'; fails(d, 'emoji');
  d = fresh(); d.messages.killed.texts[0] += ' ❤️'; fails(d, 'emoji');
  d = fresh(); d.messages.buttons.enter = '\u{1F3AE} Войти'; fails(d, 'messages.buttons.enter: emoji');
});

test('length: the banner strip, the text limit, the worst-case slot values, Telegram\'s limit', () => {
  let d = fresh(); d.messages.banner.texts[0] = 'а'.repeat(111); fails(d, '111 characters, limit 110');
  d = fresh(); d.messages.banner.texts[0] = 'а'.repeat(110); assert.deepEqual(check(d).errors, []);
  d = fresh(); d.messages.killed.texts[0] = 'а'.repeat(601); fails(d, '601 characters, limit 600');
  d = fresh(); d.messages.levelUp.texts[0] = `${'а'.repeat(570)} {hero} {skill} {fromLevel} {toLevel}`; fails(d, 'with the longest slot values, limit 600');
  d = fresh(); d.messages.killed.texts[0] = 'а'.repeat(5000); fails(d, "Telegram's limit is 4096");
});

test('commands and Latin words: only the known commands and the product name', () => {
  let d = fresh(); d.messages.muteDone.texts[0] += ' /mute'; fails(d, 'command /mute is not one of');
  d = fresh(); d.messages.killed.texts[0] += ' Rat Tail'; fails(d, 'Latin word "Rat"');
  d = fresh(); d.messages.killed.texts[0] += ' Whirlwind'; fails(d, 'Latin word "Whirlwind"');
  d = fresh(); d.messages.killed.texts[0] += ' в Telegram и Interlude T'; assert.deepEqual(check(d).errors, []);
});

// --- the honesty table --------------------------------------------------------------------------------------------------------------------

/** One text that must trip each entry of FORBIDDEN_CLAIMS, in a kind/group where it applies. */
const CLAIM_EXAMPLES = {
  xp: ['killed', 'texts', '{hero} получил много опыта.'],
  digits: ['nudge', 'texts', 'Через 3 часа «Создать героя за меня» всё ещё доступно.'],
  'loot-judgement': ['nudge', 'texts', 'Нажми «Создать героя за меня»: тебя ждёт редкая находка.'],
  'loot-facts': ['killed', 'texts', '{hero} погиб, а добыча пропала.'],
  'drop-claim': ['nudge', 'texts', 'Нажми «Создать героя за меня»: из тумана иногда выпадают чудеса.'],
  gold: ['story', 'texts', '{hero} заработал золото: {kills} побед за {hours} ч, уровень {level}.'],
  penalty: ['killed', 'texts', '{hero} погиб и потерял всё.'],
  'live-claim': ['story', 'texts', '{hero} всё ещё воюет: {kills} побед за {hours} ч, уровень {level}.'],
  'exists-state': ['createExists', 'texts', 'У тебя уже есть <b>{hero}</b>: он на полях.'],
  'idle-claim': ['story', 'liveTexts', '{hero} сейчас не в бою: {kills} побед за {hours} ч, уровень {level}.'],
  'story-reason': ['story', 'idleTexts', '{hero} погиб: {kills} побед за {hours} ч, уровень {level}.'],
  'stopped-death': ['stopped', 'texts', '{hero} погиб, автобой остановился.'],
  'quest-boss': ['levelUp', 'texts', '{hero}: {fromLevel} {toLevel} {skill}. Он победил босса.'],
  'duration-band': ['story', 'texts', 'Прошло около суток: {hero}, {kills} побед, {hours} ч, уровень {level}.'],
  personify: ['killed', 'texts', '{hero} скучает без тебя.'],
  'reward-promise': ['nudge', 'texts', 'Нажми «Создать героя за меня» и получи награду.'],
  rename: ['nameTaken', 'texts', 'Это имя занято. Позже ты сможешь сменить имя героя. Напиши другое или выбери кнопку ниже.'],
  'bot-picks-name': ['nudge', 'texts', 'Нажми «Создать героя за меня»: имя подберётся само.'],
  'name-strength': ['nameLost', 'texts', 'Имя заняли. Выбери новое ниже: с ним герой станет сильнее.'],
  'read-receipt': ['killed', 'texts', '{hero} погиб. Ты прочитал это?'],
  trademark: ['nudge', 'texts', 'Нажми «Создать героя за меня»: игра как Lineage.'],
};

test('forbidden claims: every entry of the table has an example that fails', () => {
  assert.deepEqual(Object.keys(CLAIM_EXAMPLES).sort(), FORBIDDEN_CLAIMS.filter((c) => !c.warn).map((c) => c.id).sort(), 'add an example for a new table entry');
  for (const [id, [kind, group, text]] of Object.entries(CLAIM_EXAMPLES)) {
    const d = fresh();
    const slotsOf = [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
    for (const s of slotsOf) if (!d.messages[kind].slots.includes(s)) d.messages[kind].slots.push(s);
    d.messages[kind][group] = [text];
    fails(d, `(${id}:`);
  }
});

test('forbidden claims: the flagged groups may say what the others may not', () => {
  const d = fresh();
  const r = check(d);
  assert.deepEqual(r.errors, []);
  assert.ok(d.messages.story.liveTexts.some((t) => /всё ещё/.test(t)), 'the live variant carries the "still fighting" claim');
  assert.ok(d.messages.story.idleTexts.some((t) => /не в бою/.test(t)), 'the idle variant carries the "not fighting" claim');
});

test('forbidden claims: a gold slot makes the gold wording legal; pressure wording is a warning', () => {
  let d = fresh();
  d.messages.story.slots.push('gold');
  d.messages.story.texts[0] = '<b>{hero}</b>: {kills} побед за {hours} ч, уровень {level}, золота прибавилось: {gold}.';
  assert.deepEqual(check(d).errors, []);
  d = fresh();
  d.messages.nudge.texts[0] += ' Скорее!';
  const r = check(d);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => w.includes('(pressure:')));
});

test('createExists: hero slot only, two variants, no claim about what the hero is doing', () => {
  const { messages } = fresh();
  assert.ok(KINDS.includes('createExists'));
  assert.deepEqual(messages.createExists.slots, ['hero']);
  assert.equal(messages.createExists.texts.length, 2);
  assert.equal(messages.createExists.liveTexts, undefined);
  let d = fresh();
  d.messages.createExists.texts[0] = '<b>{hero}</b> сейчас на полях у Дозорного поста, автобой включён.'; fails(d, '(exists-state:');
  d = fresh(); d.messages.createExists.texts[0] += ' Побед в бою — {kills}.'; fails(d, '{kills} is not listed in messages.createExists.slots');
  d = fresh(); d.messages.createExists.texts[0] += ' {zone}'; fails(d, '{zone} is not in the slot registry');
  d = fresh(); d.messages.createExists.slots.push('level'); fails(d, '"level" is listed but no text of the kind uses it');
  d = fresh(); d.messages.createExists.texts[0] = '<b>{hero}</b> всё ещё в бою, зайди в игру.'; fails(d, '(live-claim:');
  d = fresh(); delete d.messages.createExists; fails(d, 'messages.createExists: missing');
  d = fresh(); d.messages.createExists.liveTexts = ['x']; fails(d, 'messages.createExists.liveTexts: unknown key');
  d = fresh(); d.messages.createExists.texts.length = 1; assert.ok(check(d).warnings.some((w) => w.includes('messages.createExists.texts: 1 variant(s)')));
});

test('name choice: four kinds without slots, each tells the player to choose or type (no "ниже" needed), none promises a rename', () => {
  const { messages } = fresh();
  assert.deepEqual(NAME_KINDS, ['namePrompt', 'nameTaken', 'nameInvalid', 'nameLost']);
  for (const kind of NAME_KINDS) {
    assert.ok(KINDS.includes(kind), `${kind} is a known kind`);
    assert.deepEqual(messages[kind].slots, [], `${kind} has no slots`);
    assert.equal(messages[kind].liveTexts, undefined);
    assert.ok(messages[kind].texts.length >= MIN_VARIANTS[kind], `${kind} has at least ${MIN_VARIANTS[kind]} variant(s)`);
  }
  let d = fresh(); delete d.messages.nameLost; fails(d, 'messages.nameLost: missing');
  d = fresh(); d.messages.namePrompt.liveTexts = ['x']; fails(d, 'messages.namePrompt.liveTexts: unknown key');
  d = fresh(); d.messages.nameTaken.slots.push('hero'); fails(d, '"hero" is listed but no text of the kind uses it');
  d = fresh(); d.messages.nameTaken.texts[0] = 'Имя <b>{hero}</b> занято. Выбери кнопку ниже.'; fails(d, '{hero} is not listed in messages.nameTaken.slots');
  d = fresh(); d.messages.nameLost.texts.length = 1; assert.ok(check(d).warnings.some((w) => w.includes('messages.nameLost.texts: 1 variant(s)')));
  // the picture step: the caption is the text, the name is under it and the buttons are under that, so no text has to say "ниже"; it must still invite an action
  d = fresh(); d.messages.nameLost.texts[0] = 'Это имя только что заняли: кто-то успел раньше.'; fails(d, 'messages.nameLost.texts[0]: must tell the player what to do');
  d = fresh(); d.messages.namePrompt.texts[1] = 'Как назовём героя? Имя появится на картинке.'; fails(d, 'messages.namePrompt.texts[1]: must tell the player what to do');
  for (const kind of NAME_KINDS) {
    for (const text of ['Введи имя или выбери из предложенных', 'Нажми на кнопку', 'Выбрать можно любое', 'Напиши своё имя', 'Это имя занято. Набери другое.']) {
      d = fresh(); d.messages[kind].texts[0] = kind === 'nameInvalid' ? `${text}. Правило: от ${SERVER_NAME_LIMITS.min} до ${SERVER_NAME_LIMITS.max} символов, латинские буквы, цифры и подчёркивание.` : text;
      assert.deepEqual(check(d).errors.filter((e) => e.includes(`messages.${kind}.texts[0]`)), [], `${kind}: "${text}" has no "ниже" and is accepted`);
    }
  }
  d = fresh(); d.messages.namePrompt.texts[0] = 'Как назовём героя? Потом имя можно будет сменить, а сейчас нажми на кнопку ниже или напиши своё.'; fails(d, '(rename:');
  d = fresh(); d.messages.nameLost.texts[1] = 'Это имя занято, но имя героя можно изменить позже. Ниже новые имена.'; fails(d, '(rename:');
  d = fresh(); d.messages.createDone.texts[0] += ' Имя можно переименовать.'; fails(d, '(rename:');
  d = fresh(); d.messages.namePrompt.texts[0] += ' Герой получит награду за красивое имя.'; fails(d, '(reward-promise:');
  d = fresh(); d.messages.nameTaken.texts[0] += ' Герой станет сильнее.'; fails(d, '(name-strength:');
  d = fresh(); d.messages.nameLost.texts[0] += ' Хорошее имя даст герою силу.'; fails(d, '(name-strength:');
  d = fresh(); d.messages.killed.texts[0] = '<b>{hero}</b> пал в бою, но стал сильнее: автобой остановлен.'; assert.ok(!check(d).errors.some((e) => e.includes('(name-strength:')), 'scoped to the name kinds');
});

test('name choice: SERVER_NAME_LIMITS is read out of the SERVER_NAME_RE line, which keeps its exact shape (a C# test extracts that literal)', () => {
  const source = readFileSync(SCRIPT, 'utf8');
  const lines = source.split('\n').filter((l) => l.startsWith('const SERVER_NAME_RE'));
  assert.equal(lines.length, 1);
  const m = /^const SERVER_NAME_RE = \/\^\[A-Za-z0-9_\]\{(\d+),(\d+)\}\$\/;$/.exec(lines[0].trimEnd());
  assert.ok(m, `the line must stay "const SERVER_NAME_RE = /^[A-Za-z0-9_]{min,max}$/;", got: ${lines[0]}`);
  assert.deepEqual(SERVER_NAME_LIMITS, { min: Number(m[1]), max: Number(m[2]) });
});

test('name choice: nameInvalid states the two limits of the game\'s name rule (SERVER_NAME_RE) as digits, and only those', () => {
  const { messages } = fresh();
  const lo = SERVER_NAME_LIMITS.min;
  const hi = SERVER_NAME_LIMITS.max;
  for (const t of messages.nameInvalid.texts) {
    assert.deepEqual([...t.matchAll(/\d+/g)].map((m) => m[0]).sort(), [String(hi), String(lo)].sort(), t);
    assert.ok(/латин/.test(t) && /цифр/.test(t) && /подчёрк/.test(t), 'the rule words');
  }
  // no other text may carry a number: the exemption is for nameInvalid alone
  let d = fresh(); d.messages.nameTaken.texts[0] += ` Не больше ${hi} символов.`; fails(d, '(digits:');
  d = fresh(); d.messages.namePrompt.texts[0] += ` От ${lo} до ${hi} символов.`; fails(d, '(digits:');
  // a text with the wrong numbers fails instead of misleading the player
  d = fresh(); d.messages.nameInvalid.texts[0] = d.messages.nameInvalid.texts[0].replace(String(hi), String(hi + 4)); fails(d, `the number ${hi + 4} is neither the minimum (${lo}) nor the maximum (${hi})`); fails(d, `must state the maximum length of SERVER_NAME_RE (${hi}) as digits`);
  d = fresh(); d.messages.nameInvalid.texts[1] = d.messages.nameInvalid.texts[1].replace(String(lo), String(lo + 1)); fails(d, `messages.nameInvalid.texts[1]: must state the minimum length of SERVER_NAME_RE (${lo}) as digits`);
  d = fresh(); d.messages.nameInvalid.texts[0] = 'Такое имя не подойдёт: латинские буквы, цифры и подчёркивание. Выбери кнопку ниже.'; fails(d, `must state the minimum length of SERVER_NAME_RE (${lo}) as digits`); fails(d, `must state the maximum length of SERVER_NAME_RE (${hi}) as digits`);
  // the generator's limits (names.json) are not the game's rule: changing them neither breaks nor changes the nameInvalid check
  d = fresh(); d.names.maxLength = hi - 4; d.names.minLength = lo + 1; assert.deepEqual(check(d).errors, [], 'the committed texts still state the game\'s rule');
  d = fresh(); d.names.maxLength = hi - 4; d.messages.nameInvalid.texts = [`Не подойдёт: от ${lo} до ${hi - 4} символов, латинские буквы, цифры и подчёркивание. Выбери кнопку ниже.`]; fails(d, `the number ${hi - 4} is neither the minimum (${lo}) nor the maximum (${hi})`);
  // the rule's words
  d = fresh(); d.messages.nameInvalid.texts[0] = `Такое имя не подойдёт: от ${lo} до ${hi} символов, буквы и цифры, знак подчёркивания. Выбери кнопку ниже.`; fails(d, 'messages.nameInvalid.texts[0]: must mention the Latin letters');
  d = fresh(); d.messages.nameInvalid.texts[1] = `Правило: от ${lo} до ${hi} символов, латиница и подчёркивание. Выбери кнопку ниже.`; fails(d, 'messages.nameInvalid.texts[1]: must mention the digits of the name rule');
  d = fresh(); d.messages.nameInvalid.texts[1] = `Правило: от ${lo} до ${hi} символов, латиница и цифры. Выбери кнопку ниже.`; fails(d, 'must mention the underscore of the name rule');
  // a text with the exact limits and the rule words is clean
  d = fresh(); d.messages.nameInvalid.texts = [`Не подойдёт: от ${lo} до ${hi} символов, латинские буквы, цифры и подчёркивание. Выбери кнопку ниже.`]; assert.deepEqual(check(d).errors, []);
});

test('name choice: no nudge says the bot picks the name, every nudge still names the create button', () => {
  const { messages } = fresh();
  for (const t of messages.nudge.texts) {
    assert.ok(t.includes(`«${messages.buttons.create}»`), t);
    assert.ok(!/подбер[её]т|даст\s+ему\s+имя|готов\S*\s+имен/iu.test(t), t);
  }
  for (const old of [
    'Нажми «Создать героя за меня»: бот даст ему имя и выведет на поля.',
    'Один тап, и у тебя появится герой с готовым именем. Нажми «Создать героя за меня».',
    'Нажми «Создать героя за меня»: имя подберётся само.',
    'Нажми «Создать героя за меня»: бот сам выберет имя.',
    'Нажми «Создать героя за меня»: бот придумает имя.',
    'Нажми «Создать героя за меня»: у героя будет готовое имя.',
  ]) {
    const d = fresh(); d.messages.nudge.texts[0] = old; fails(d, '(bot-picks-name:');
  }
  // the claim is scoped to the nudge and the name kinds: a text about something else may use these words
  const d = fresh(); d.messages.killed.texts[0] = '<b>{hero}</b> погиб, но имя подберётся: автобой остановлен.'; assert.ok(!check(d).errors.some((e) => e.includes('(bot-picks-name:')));
});

// --- the stop on a find (the auto-hero build): the kind `found`, the nettle, the epic stick, Constable Hale --------------------------------------

test('found: a known kind with the slots hero, level and kills, two variants, and the committed texts pass', () => {
  const { messages } = fresh();
  assert.ok(KINDS.includes('found'));
  assert.deepEqual([...messages.found.slots].sort(), ['hero', 'kills', 'level']);
  assert.equal(messages.found.texts.length, 2);
  assert.equal(messages.found.liveTexts, undefined);
  assert.deepEqual(check(fresh()).errors, []);
  assert.match(check(fresh()).counts['messages.found'], /^2 text\(s\)/);
  let d = fresh(); delete d.messages.found; fails(d, 'messages.found: missing');
  d = fresh(); d.messages.found.liveTexts = ['x']; fails(d, 'messages.found.liveTexts: unknown key');
  d = fresh(); d.messages.found.slots.push('hours'); fails(d, '"hours" is listed but no text of the kind uses it');
  d = fresh(); d.messages.found.texts[0] += ' Уровень {fromLevel}.'; fails(d, '{fromLevel} is not listed in messages.found.slots');
  d = fresh(); d.messages.found.texts.length = 1; assert.ok(check(d).warnings.some((w) => w.includes('messages.found.texts: 1 variant(s)')));
  // every text is about the find and names the hero, the kills and the level
  for (const t of messages.found.texts) assert.ok(/<b>\{hero\}<\/b>/.test(t) && /\{kills\}/.test(t) && /\{level\}/.test(t) && /Палк/.test(t), t);
});

test('found: the epic stick, the waiting report to Constable Hale and "waits in the game" pass in exactly these words, in this kind only', () => {
  const asFound = (text) => { const d = fresh(); d.messages.found.texts[0] = text; return check(d); };
  const base = '<b>{hero}</b> достал из крапивы {STICK}. Побед в бою — {kills}, уровень — {level}.';
  const stick = (s) => base.replace('{STICK}', s);
  // the exact phrases
  assert.deepEqual(asFound(stick('эпическую Палку для крапивы')).errors, []);
  assert.deepEqual(asFound(`${stick('эпическую Палку для крапивы')} Герой ждёт тебя в игре: на посту его ждёт констебль Хейл.`).errors, []);
  assert.deepEqual(asFound(`${stick('эпическую Палку для крапивы')} Забери героя с поля: задание доложиться констеблю уже ждёт.`).errors, []);
  // a different loot judgement, another item, a quest or a boss, a feeling: still refused in `found`
  const refused = (text, id) => assert.ok(asFound(text).errors.some((e) => e.includes(`(${id}:`)), `${id}: ${text}`);
  refused(stick('эпический меч'), 'loot-judgement');
  refused(stick('редкую Палку для крапивы'), 'loot-judgement');
  refused(stick('эпическую Палку для крапивы и легендарный щит'), 'loot-judgement');
  refused(`${stick('эпическую Палку для крапивы')} Забери героя: квест уже ждёт.`, 'quest-boss');
  refused(`${stick('эпическую Палку для крапивы')} Забери героя: задание убить босса уже ждёт.`, 'quest-boss');
  refused(`${stick('эпическую Палку для крапивы')} Герой скучает и ждёт тебя дома.`, 'personify');
  refused(`${stick('эпическую Палку для крапивы')} Герой скучает по тебе.`, 'personify');
  refused(`${stick('эпическую Палку для крапивы')} Вместе с ней выпал хвост.`, 'loot-facts');
  refused(`${stick('эпическую Палку для крапивы')} Герой всё ещё воюет.`, 'live-claim');
  refused(`${stick('эпическую Палку для крапивы')} Это даёт 2 урона.`, 'digits');
  refused(`${stick('эпическую Палку для крапивы')} Герой получил награду.`, 'reward-promise');
  // the permission is for `found`: the same words in another kind are refused
  for (const [kind, id, text] of [
    ['killed', 'loot-judgement', '<b>{hero}</b> пал в бою, а с ним пропала эпическая Палка для крапивы.'],
    ['stopped', 'quest-boss', 'Автобой героя <b>{hero}</b> остановился: задание доложиться констеблю ждёт.'],
    ['stopped', 'personify', 'Автобой героя <b>{hero}</b> остановился. Герой ждёт тебя в игре.'],
  ]) {
    const d = fresh(); d.messages[kind].texts[0] = text;
    assert.ok(check(d).errors.some((e) => e.includes(`(${id}:`)), `${kind} ${id}`);
  }
});

test('the nettle: only the createDone promise may speak of a drop, in its own words', () => {
  const { messages } = fresh();
  const promise = /из крапивы выпадает что-то необычное\. Как выпадет, я напишу\./;
  assert.ok(promise.test(messages.createDone.texts[0]), 'createDone no. 1 holds the nettle promise');
  assert.ok(messages.nudge.texts[2].endsWith('а крапивы на поле хватает.'), 'nudge no. 3 names the nettle');
  assert.deepEqual(check(fresh()).errors, []);
  // the promise itself is the one thing in createDone; the same words elsewhere, and any other drop, are refused
  let d = fresh(); d.messages.createDone.texts[1] += ' Говорят, если бить её долго, из крапивы выпадает что-то необычное. Как выпадет, я напишу.'; assert.deepEqual(check(d).errors, [], 'the second variant may carry the promise too');
  d = fresh(); d.messages.createDone.texts[0] = d.messages.createDone.texts[0].replace('что-то необычное', 'золото'); assert.ok(check(d).errors.some((e) => e.includes('(drop-claim:')));
  d = fresh(); d.messages.createDone.texts[0] += ' Иногда выпадает зелье.'; fails(d, '(drop-claim:');
  d = fresh(); d.messages.createDone.texts[0] += ' Из крапивы может выпасть что-то хорошее.'; fails(d, '(drop-claim:');
  d = fresh(); d.messages.nudge.texts[2] += ' Из крапивы выпадает что-то необычное.'; fails(d, '(drop-claim:');
  d = fresh(); d.messages.createExists.texts[0] += ' Как выпадет, я напишу.'; fails(d, '(drop-claim:');
  d = fresh(); d.messages.unmuteDone.texts[0] += ' Как выпадет, я напишу.'; fails(d, '(drop-claim:');
  d = fresh(); d.messages.killed.texts[0] += ' Как выпадет, я напишу.'; fails(d, '(drop-claim:');
  d = fresh(); d.messages.found.texts[0] += ' Из крапивы выпадает что-то необычное.'; fails(d, '(drop-claim:');
});

test('too few variants is a warning, not an error', () => {
  const d = fresh();
  d.messages.nudge.texts.length = 1;
  const r = check(d);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => w.includes('messages.nudge.texts: 1 variant(s)')));
  // the name prompt is the owner's single sentence: one variant is enough there, the other name kinds still want two
  assert.equal(MIN_VARIANTS.namePrompt, 1);
  const names = fresh();
  names.messages.namePrompt.texts.length = 1;
  assert.deepEqual(check(names).warnings, []);
  for (const kind of ['nameTaken', 'nameInvalid', 'nameLost']) {
    assert.equal(MIN_VARIANTS[kind], 2, kind);
    const one = fresh();
    one.messages[kind].texts.length = 1;
    assert.ok(check(one).warnings.some((w) => w.includes(`messages.${kind}.texts: 1 variant(s), 2 planned`)), kind);
  }
});

// --- buttons and mentions ------------------------------------------------------------------------------------------------------------------

test('buttons: label limits, plain text, distinct labels', () => {
  let d = fresh(); d.messages.buttons.create = 'а'.repeat(33); fails(d, 'messages.buttons.create: 33 characters, limit 32');
  d = fresh(); d.messages.buttons.allow = 'Разрешить боту писать'; fails(d, 'messages.buttons.allow: 21 characters, limit 16');
  d = fresh(); d.messages.buttons.enter = '<b>Войти</b>'; fails(d, 'messages.buttons.enter: a button label is plain text');
  d = fresh(); d.messages.buttons.enter = d.messages.buttons.create; fails(d, 'is used by another button');
  d = fresh(); d.messages.buttons.enter = ''; fails(d, 'messages.buttons.enter: missing or empty');
  d = fresh(); d.messages.buttons.useName = 'а'.repeat(33); fails(d, 'messages.buttons.useName: 33 characters, limit 32');
  d = fresh(); d.messages.buttons.random = d.messages.buttons.useName; fails(d, 'is used by another button');
  d = fresh(); delete d.messages.buttons.useName; fails(d, 'messages.buttons.useName: missing');
  d = fresh(); delete d.messages.buttons.random; fails(d, 'messages.buttons.random: missing');
});

test('the mute button is gone: the committed data has no label for it; a label still in a file is checked like any other', () => {
  const committed = fresh();
  assert.equal(committed.messages.buttons.mute, undefined, 'the committed data carries no mute label');
  assert.deepEqual(check(committed).errors, []);
  // An older copy that still has the label: unmuteDone must keep pointing at that button.
  const old = fresh();
  old.messages.buttons.mute = 'Не писать мне';
  fails(old, 'messages.unmuteDone.texts[0]: must mention the button «Не писать мне»');
  old.messages.unmuteDone.texts = old.messages.unmuteDone.texts.map((t) => `${t} Если надоест, нажми «Не писать мне».`);
  assert.deepEqual(check(old).errors, [], 'with the label named in every unmuteDone text the old shape still validates');
  // A label that is there is plain text and short, like any other.
  const bad = fresh();
  bad.messages.buttons.mute = '<b>Не писать</b>';
  fails(bad, 'messages.buttons.mute: a button label is plain text');
  const long = fresh();
  long.messages.buttons.mute = 'а'.repeat(33);
  fails(long, 'messages.buttons.mute: 33 characters, limit 32');
  const twin = fresh();
  twin.messages.buttons.mute = twin.messages.buttons.enter;
  fails(twin, 'is used by another button');
  const empty = fresh();
  empty.messages.buttons.mute = '';
  fails(empty, 'messages.buttons.mute: missing or empty');
});

test('mentions: the nudge names its create button, unmute names the mute button only while that label exists, mute names /notify', () => {
  let d = fresh(); d.messages.nudge.texts[0] = 'Создай героя.'; fails(d, 'messages.nudge.texts[0]: must mention the button');
  d = fresh(); d.messages.buttons.create = 'Создать героя'; fails(d, 'must mention the button «Создать героя»');
  // no mute label (the committed data): unmuteDone has no button to name
  d = fresh(); d.messages.unmuteDone.texts[0] = 'Снова пишу.';
  assert.ok(!check(d).errors.some((e) => e.includes('messages.unmuteDone')), 'nothing is required of unmuteDone without a mute label');
  // the label back in the file: the old rule holds again
  d.messages.buttons.mute = 'Не писать мне'; fails(d, 'messages.unmuteDone.texts[0]: must mention the button');
  d = fresh(); d.messages.muteDone.texts[1] = 'Принято: тишина.'; fails(d, 'messages.muteDone.texts[1]: must mention the /notify command');
});

// --- the English overlay (messages.en.json) ------------------------------------------------------------------------------------------------

test('translations: the committed English overlay is loaded with the data and passes; the structure it is checked against is the Russian one', () => {
  const d = fresh();
  assert.deepEqual(Object.keys(d.translations), ['en']);
  assert.deepEqual(OVERLAY_LANGUAGES, ['en']);
  const r = check(d);
  assert.deepEqual([r.errors, r.warnings], [[], []]);
  assert.equal(r.counts['messages.en.nameInvalid'], '2 text(s), longest 227/600');
  assert.equal(r.counts['messages.en.buttons'], '4/4 labels');
  const without = fresh();
  delete without.translations;
  assert.deepEqual(check(without).errors, [], 'no overlay is fine: the texts are Russian');
});

test('translations: a partial overlay only warns (the Russian text is used); a key messages.json lacks, a bad slot list, broken HTML, emoji, Cyrillic, digits and wrong name-rule numbers are errors', () => {
  const warns = (d, part) => assert.ok(check(d).warnings.some((w) => w.includes(part)), `expected a warning containing "${part}"`);
  let d = fresh(); delete d.translations.en.nameTaken; assert.deepEqual(check(d).errors, []); warns(d, 'messages.en.json: "nameTaken" is missing: the Russian texts are used');
  d = fresh(); delete d.translations.en.buttons.random; assert.deepEqual(check(d).errors, []); warns(d, 'the button "random" is missing: the Russian label is used');
  d = fresh(); delete d.translations.en.buttons; assert.deepEqual(check(d).errors, []); warns(d, '"buttons" is missing');
  d = fresh(); d.translations.en = {}; assert.deepEqual(check(d).errors, []);
  d = fresh(); d.translations.en.nudge = { slots: [], texts: ['A nudge'] }; assert.deepEqual(check(d).errors, []); warns(d, '"nudge" is not used');
  d = fresh(); d.translations.en.buttons.allow = 'Allow'; assert.deepEqual(check(d).errors, []); warns(d, 'the button "allow" is not used');

  d = fresh(); d.translations.en.bogus = { slots: [], texts: ['x'] }; fails(d, 'messages.en.json: "bogus" is not a key of messages.json');
  d = fresh(); d.translations.en.buttons.bogus = 'x'; fails(d, 'messages.en.buttons.bogus: unknown button');
  d = fresh(); d.translations.en.namePrompt = 'Type a name'; fails(d, 'messages.en.namePrompt: not an object');
  d = fresh(); d.translations.en.namePrompt.liveTexts = ['x']; fails(d, 'messages.en.namePrompt.liveTexts: unknown key (allowed: slots, texts)');
  d = fresh(); d.translations.en.namePrompt.texts = []; fails(d, 'messages.en.namePrompt.texts: missing, not an array or empty');
  d = fresh(); d.translations.en.namePrompt.texts = [' ']; fails(d, 'messages.en.namePrompt.texts[0]: not a non-empty string');
  d = fresh(); d.translations.en.nameTaken.texts[1] = d.translations.en.nameTaken.texts[0]; fails(d, 'messages.en.nameTaken.texts[1]: the same text twice');
  d = fresh(); d.translations.en.nameTaken.slots = ['hero']; fails(d, 'messages.en.nameTaken.slots: must be the Russian list []');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'The name {hero} is taken.'; fails(d, 'messages.en.nameTaken.texts[0]: {hero} is not listed in messages.nameTaken.slots');
  d = fresh(); d.translations.en.createDone.texts[0] = 'Done, {hero} and {kills}.'; fails(d, '{kills} is not listed in messages.createDone.slots');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'Taken { oops }.'; fails(d, 'messages.en.nameTaken.texts[0]: a stray "{" or "}"');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'Taken. <b>Try again.'; fails(d, 'messages.en.nameTaken.texts[0]: unclosed <b>');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'Taken. <a href="x">Try</a> again.'; fails(d, 'messages.en.nameTaken.texts[0]: tag <a> is not allowed');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'Taken & lost.'; fails(d, 'messages.en.nameTaken.texts[0]: a bare "&"');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'Taken \u{1F600}.'; fails(d, 'messages.en.nameTaken.texts[0]: emoji');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'Taken, из the list.'; fails(d, 'messages.en.nameTaken.texts[0]: Cyrillic letters in a en text (a picture and its caption are in one language)');
  d = fresh(); d.translations.en.nameTaken.texts[0] = 'x'.repeat(601); fails(d, 'messages.en.nameTaken.texts[0]: 601 characters, limit 600');
  d = fresh(); d.translations.en.createDone.texts[0] = 'Done, <b>{hero}</b>. ' + 'x'.repeat(590); fails(d, 'characters with the longest slot values, limit 600');
  d = fresh(); d.translations.en.nameTaken.texts[0] += ' Try 5 times.'; fails(d, 'messages.en.nameTaken.texts[0]: digits are only for the name rule, in nameInvalid');
  // the name rule in nameInvalid: its two limits as digits, the game's ones, and no other number
  const lo = SERVER_NAME_LIMITS.min;
  const hi = SERVER_NAME_LIMITS.max;
  d = fresh(); d.translations.en.nameInvalid.texts[0] = 'That name will not do: Latin letters, digits and the underscore. Type another one.'; fails(d, `messages.en.nameInvalid.texts[0]: must state the minimum length of SERVER_NAME_RE (${lo}) as digits`); fails(d, `must state the maximum length of SERVER_NAME_RE (${hi}) as digits`);
  d = fresh(); d.translations.en.nameInvalid.texts[1] = d.translations.en.nameInvalid.texts[1].replace(String(hi), String(hi + 4)); fails(d, `messages.en.nameInvalid.texts[1]: the number ${hi + 4} is neither the minimum (${lo}) nor the maximum (${hi})`);
  d = fresh(); assert.ok(d.translations.en.nameInvalid.texts.every((t) => t.includes(String(lo)) && t.includes(String(hi))), 'the committed English texts state both limits');
});

test('translations: a button label is plain, short, without emoji or Cyrillic, and not another button\'s label (the merged set: the English one or the Russian one it falls back to)', () => {
  let d = fresh(); d.translations.en.buttons.create = '<b>Create</b>'; fails(d, 'messages.en.buttons.create: a button label is plain text');
  d = fresh(); d.translations.en.buttons.create = 'x'.repeat(33); fails(d, 'messages.en.buttons.create: 33 characters, limit 32');
  d = fresh(); d.translations.en.buttons.create = ''; fails(d, 'messages.en.buttons.create: missing or empty');
  d = fresh(); d.translations.en.buttons.create = 'Create \u{1F600}'; fails(d, 'messages.en.buttons.create: emoji');
  d = fresh(); d.translations.en.buttons.create = 'Создать'; fails(d, 'messages.en.buttons.create: Cyrillic letters in a en label');
  d = fresh(); d.translations.en.buttons.random = d.translations.en.buttons.useName; fails(d, 'messages.en.buttons.random: label "Use this" is used by another button');
  d = fresh(); d.translations.en.buttons.useName = d.messages.buttons.allow; fails(d, 'is used by another button');
  d = fresh(); d.translations = 'x'; assert.deepEqual(check(d).errors, ['translations: not an object']);
  d = fresh(); d.translations.en = 'x'; fails(d, 'messages.en.json: not an object');
});

test('translations: loadEngagementData reads messages.en.json only when the file is there (the key is absent otherwise), and a file that is not JSON throws naming it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'engagement-data-test-'));
  try {
    for (const file of ['messages.json', 'rules.json', 'names.json']) writeFileSync(join(dir, file), readFileSync(join(DEFAULT_DATA_DIR, file)));
    assert.equal('translations' in loadEngagementData(dir), false);
    writeFileSync(join(dir, 'messages.en.json'), '{ "namePrompt": { "slots": [], "texts": ["Type a name"] } }');
    assert.deepEqual(loadEngagementData(dir).translations, { en: { namePrompt: { slots: [], texts: ['Type a name'] } } });
    writeFileSync(join(dir, 'messages.en.json'), '{ not json');
    assert.throws(() => loadEngagementData(dir), /messages\.en\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('texts that promise "раза в сутки" must match rules.dailyCapHours', () => {
  const d = fresh();
  d.rules.dailyCapHours = 12;
  fails(d, 'promises "раза в сутки" but rules.dailyCapHours is 12');
});

// --- rules --------------------------------------------------------------------------------------------------------------------------------

test('rules: shape, ranges and cross-checks', () => {
  let d = fresh(); d.rules.sendWindow.toHour = d.rules.sendWindow.fromHour; fails(d, 'toHour must be later than fromHour');
  d = fresh(); d.rules.sendWindow.fromHour = 24; fails(d, 'rules.sendWindow.fromHour: 24 is outside 0..23');
  d = fresh(); d.rules.sendWindow.utcOffsetMinutes = 100; fails(d, 'a multiple of 15 minutes');
  d = fresh(); d.rules.ignored.quietAfter = 0; fails(d, 'rules.ignored.quietAfter: 0 is outside 1..10');
  d = fresh(); d.rules.ignored.quietAfter = 2.5; fails(d, 'must be a whole number');
  d = fresh(); d.rules.nudge.afterHours = '3'; fails(d, 'rules.nudge.afterHours: must be a number');
  d = fresh(); d.rules.banner.afterFirstLevelUp = 'yes'; fails(d, 'rules.banner.afterFirstLevelUp: must be true or false');
  d = fresh(); d.rules.story.minAwayHours = 200; fails(d, 'rules.story.minAwayHours: 200 is outside 1..168');
  d = fresh(); delete d.rules.events; fails(d, 'rules.events: missing');
  d = fresh(); delete d.rules.reaction.windowHours; fails(d, 'rules.reaction.windowHours: missing');
  d = fresh(); d.rules.extra = 1; fails(d, 'rules.extra: unknown key');
  d = fresh(); d.rules.events.dropAfterHours = 12; fails(d, 'is shorter than the 13 hours the window is closed');
  d = fresh(); d.rules.ignored.backoffHours = 12; fails(d, 'is shorter than rules.dailyCapHours');
  d = fresh(); d.rules.reaction.windowHours = 30; fails(d, 'is longer than rules.dailyCapHours');
});

// --- names --------------------------------------------------------------------------------------------------------------------------------

test('names: characters, lengths, duplicates, stoplist, bad words', () => {
  let d = fresh(); d.names.stems[0] = 'Ál'; fails(d, 'names.stems[0]');
  d = fresh(); d.names.endings[0] = 'Aric'; fails(d, 'names.endings[0]');
  d = fresh(); d.names.stems = ['Eld', 'El']; d.names.endings = ['in', 'din', 'ric']; fails(d, 'is made twice');
  d = fresh(); d.names.stems.push('Eld'); fails(d, 'listed twice');
  d = fresh(); d.names.stems = ['Al']; d.names.endings = ['ric']; d.names.stoplist.push('alric'); fails(d, 'Alric is on the stoplist');
  d = fresh(); d.names.stems = ['Al']; d.names.endings = ['ric']; d.names.stoplist.push('alri'); d.names.stoplist.push('lric'); assert.deepEqual(check(d).errors, []);
  d = fresh(); d.names.stems = ['Kaelthorn']; d.names.endings = ['son']; fails(d, 'contains the stoplisted kaelthorn');
  d = fresh(); d.names.stems = ['Fuck']; d.names.endings = ['ric']; fails(d, 'contains "fuck"');
  d = fresh(); d.names.stems = ['Pizd']; d.names.endings = ['ric']; fails(d, 'contains "pizd"');
  d = fresh(); d.names.stems = ['Aldrothmoorfel']; d.names.endings = ['ric']; fails(d, 'is longer than maxLength 16');
  d = fresh(); d.names.maxLength = 17; fails(d, 'names.maxLength');
  d = fresh(); d.names.minLength = 2; fails(d, 'names.minLength');
  d = fresh(); d.names.minLength = 9; d.names.maxLength = 8; fails(d, 'minLength is greater than maxLength');
  d = fresh(); d.names.maxAttempts = 0; fails(d, 'names.maxAttempts');
  d = fresh(); d.names.maxLength = 8; d.names.tailDigits = 2; fails(d, 'plus a 2-digit tail exceeds maxLength 8');
  d = fresh(); d.names.mystery = 1; fails(d, 'names.mystery: unknown key');
  d = fresh(); delete d.names.stoplistSubstringMinLength; fails(d, 'names.stoplistSubstringMinLength: missing');
  d = fresh(); d.names.stoplistSubstringMinLength = 2; fails(d, 'names.stoplistSubstringMinLength');
  d = fresh(); d.names.stoplistSubstringMinLength = 17; fails(d, 'names.stoplistSubstringMinLength');
  d = fresh(); d.names.stoplistSubstringMinLength = 4.5; fails(d, 'names.stoplistSubstringMinLength');
  d = fresh(); d.names.stoplist = []; fails(d, 'names.stoplist: missing, not an array or empty');
});

test('names: stoplistSubstringMinLength is the one number of the "stoplisted word inside a name" rule (the committed value is 5)', () => {
  assert.equal(fresh().names.stoplistSubstringMinLength, 5);
  const inside = (min) => {
    const d = fresh();
    d.names.stems = ['Al']; d.names.endings = ['ric']; d.names.stoplist.push('alri'); // a 4-letter stoplisted word inside "Alric"
    d.names.stoplistSubstringMinLength = min;
    return check(d);
  };
  assert.deepEqual(inside(5).errors, [], 'a 4-letter word is only refused as a whole name when the limit is 5');
  assert.ok(inside(4).errors.some((e) => e.includes('contains the stoplisted alri')), 'at 4 the same word is refused inside a name');
  assert.ok(inside(3).errors.some((e) => e.includes('contains the stoplisted alri')));
});

test('names: variantEndings is a list of 10 or more short lowercase endings that make no bad word with a typical name', () => {
  const { names } = fresh();
  assert.ok(Array.isArray(names.variantEndings) && names.variantEndings.length >= 20 && names.variantEndings.length <= 30, 'the committed list holds 20 to 30 endings');
  assert.ok(names.variantEndings.every((e) => /^[a-z]{1,4}$/.test(e)));
  assert.equal(new Set(names.variantEndings).size, names.variantEndings.length);
  assert.ok(TYPICAL_NAMES.length >= 100 && TYPICAL_NAMES.every((n) => /^[A-Z][a-z]+$/.test(n)), 'the typical names are capitalised Latin words');
  for (const n of ['Anna', 'Maksim', 'Dmitriy', 'Aleksey', 'Sergey', 'Olga', 'Gleb', 'Ruslan']) assert.ok(TYPICAL_NAMES.includes(n), `${n} is a typical name`);
  assert.match(check(fresh()).counts.variantEndings, new RegExp(`^${names.variantEndings.length} endings, longest ${Math.max(...names.variantEndings.map((e) => e.length))} letters`));

  let d = fresh(); delete d.names.variantEndings; fails(d, 'names.variantEndings: missing, not an array or empty');
  d = fresh(); d.names.variantEndings = []; fails(d, 'names.variantEndings: missing, not an array or empty');
  d = fresh(); d.names.variantEndings = 'or'; fails(d, 'names.variantEndings: missing, not an array or empty');
  d = fresh(); d.names.variantEndings = names.variantEndings.slice(0, 9); fails(d, 'names.variantEndings: 9 endings, at least 10 are needed');
  d = fresh(); d.names.variantEndings = names.variantEndings.slice(0, 10); assert.deepEqual(check(d).errors, [], 'ten endings are enough');
  d = fresh(); d.names.variantEndings[0] = 'Or'; fails(d, 'names.variantEndings[0]: "Or" is not a lowercase Latin word of 1 to 4 letters');
  d = fresh(); d.names.variantEndings[0] = 'ör'; fails(d, 'names.variantEndings[0]');
  d = fresh(); d.names.variantEndings[0] = ''; fails(d, 'names.variantEndings[0]');
  d = fresh(); d.names.variantEndings[0] = 'a1'; fails(d, 'names.variantEndings[0]');
  d = fresh(); d.names.variantEndings[0] = 7; fails(d, 'names.variantEndings[0]');
  d = fresh(); d.names.variantEndings[0] = 'thorn'; fails(d, 'names.variantEndings[0]: "thorn" is not a lowercase Latin word of 1 to 4 letters');
  d = fresh(); d.names.variantEndings[0] = 'thar'; d.names.variantEndings.push('thar'); fails(d, '"thar" listed twice');
  d = fresh(); d.names.variantEndings.push('OR'); fails(d, 'names.variantEndings');
  // a stoplisted word is not an ending (the stoplist is the set of NPC and monster names: an ending would impersonate one)
  d = fresh(); d.names.stoplist.push('ond'); fails(d, 'names.variantEndings: "ond" is also a stoplisted word');
  // a typical name plus an ending must not hold a bad word: "Gleb" + "al" = "Glebal" ("ebal"), "Ruslan" + "us" = "Ruslanus" ("anus"), "Artur" + "dor" = "Arturdor" ("turd")
  d = fresh(); d.names.variantEndings.push('al'); fails(d, 'turns the typical name Gleb into Glebal, which contains "ebal"');
  d = fresh(); d.names.variantEndings.push('at'); fails(d, 'which contains "ebat"');
  d = fresh(); d.names.variantEndings.push('us'); fails(d, 'turns the typical name Ruslan into Ruslanus, which contains "anus"');
  d = fresh(); d.names.variantEndings.push('dor'); fails(d, 'turns the typical name Artur into Arturdor, which contains "turd"');
  d = fresh(); d.names.variantEndings.push('eil'); assert.deepEqual(check(d).errors, [], 'an ending that is clean for every typical name passes');
  // the room left for the player's own name
  d = fresh(); d.names.maxLength = 6; d.names.minLength = 4; d.names.stems = ['Al']; d.names.endings = ['ic']; d.names.tailDigits = 1; fails(d, 'leaves no room for a name of minLength 4 within maxLength 6');
});

test('names: the stoplist must cover the NPC names it is given', () => {
  const d = fresh();
  const r = validateEngagementData(d, { npcNames: ['Reeve Maud', 'Toll-Master Varg', 'Zorbulon the Unnameable'] });
  assert.ok(r.errors.some((e) => e.includes('misses "zorbulon"')));
  assert.ok(r.errors.some((e) => e.includes('misses "unnameable"')));
  assert.ok(!r.errors.some((e) => e.includes('misses "maud"') || e.includes('misses "the"')));
});

// --- the loader and the command line ------------------------------------------------------------------------------------------------------

test('the loader names the broken file; the command line exits 1 on an error', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'engagement-data-'));
  try {
    const data = fresh();
    writeFileSync(join(tmp, 'messages.json'), JSON.stringify(data.messages));
    writeFileSync(join(tmp, 'rules.json'), '{ not json');
    writeFileSync(join(tmp, 'names.json'), JSON.stringify(data.names));
    assert.throws(() => loadEngagementData(tmp), /rules\.json/);
    const broken = spawnSync(process.execPath, [SCRIPT, tmp], { encoding: 'utf8' });
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /rules\.json/);

    writeFileSync(join(tmp, 'rules.json'), JSON.stringify(data.rules));
    data.messages.killed.texts[0] = '<u>{hero}</u> погиб.';
    writeFileSync(join(tmp, 'messages.json'), JSON.stringify(data.messages));
    const bad = spawnSync(process.execPath, [SCRIPT, tmp], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /error: .*tag <u> is not allowed/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the command line prints counts and exits 0 on the committed data', () => {
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /0 error\(s\), 0 warning\(s\)/);
  assert.match(run.stdout, /messages\.banner: 3 text\(s\)/);
  assert.match(run.stdout, /names: 40 stems x 24 endings = 960 names/);
  assert.match(run.stdout, /variantEndings: 24 endings, longest 4 letters/);
  assert.match(run.stdout, /messages\.nameInvalid: 2 text\(s\)/);
});
