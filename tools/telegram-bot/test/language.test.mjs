// The language of the first-message flow (language.mjs, brief .claude/design/first-message/BRIEF.md "Languages"): the pick per update (the rule of the client's
// clientJS/src/i18n/detect.js), the per-key merge of the English overlays over the Russian files, the choice of one language for a picture and its caption, the checks of
// the English files and how the bot loads them. No Telegram, no server: the flows through the fake Telegram are in first-message.test.mjs.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chooseWelcome, loadEngagement, loadTranslations } from '../bot.mjs';
import { DEFAULT_TEXTS_PATH, repoRoot, startGifPath, textsOverlayPath } from '../config.mjs';
import { DEFAULT_DATA_DIR, loadEngagementData, validateEngagementData, validateTranslations } from '../engagementData.mjs';
import { dataFor, hasOwnKind, hasWelcomeText, languageChain, languageOf, LANGUAGES, LOCAL_BUTTONS, LOCAL_KINDS, LOCAL_TEXT_KEYS, textsFor } from '../language.mjs';
import { loadTexts, loadTextsOverlay, validateTexts, validateTextsOverlay } from '../texts.mjs';

// ---- the pick per update -------------------------------------------------------------------------------------------------------------------

// What Telegram can send: a string (any case, `-` or `_`), or nothing at all.
const CODES = ['ru', 'ru-RU', 'ru-ru', 'RU', 'Ru-Ua', 'ru_RU', ' ru ', 'en', 'en-US', 'de', 'de-DE', 'uk', 'be', 'pt-BR', 'zh-hans', 'ruu', 'r', 'rus', '', '  ', 'xx', null, undefined];

test('languageOf: ru and ru-* are Russian, everything else, a missing or a strange code included, is English', () => {
  for (const code of ['ru', 'ru-RU', 'ru-ru', 'RU', 'Ru-Ua', 'ru_RU', ' ru ']) assert.equal(languageOf({ language_code: code }), 'ru', JSON.stringify(code));
  for (const code of ['en', 'en-US', 'de', 'de-DE', 'uk', 'be', 'pt-BR', 'zh-hans', 'ruu', 'r', 'rus', '', '  ', 'xx', null, undefined, 7, {}, ['ru']]) assert.equal(languageOf({ language_code: code }), 'en', JSON.stringify(code));
  for (const from of [{}, null, undefined, 'ru', 5, { id: 1 }]) assert.equal(languageOf(from), 'en', `no language_code in ${JSON.stringify(from)}`);
  assert.deepEqual(LANGUAGES, ['en', 'ru']);
});

test('languageOf gives what the client\'s detectLanguage gives for the same Telegram language_code (the client\'s rule, run as it is)', async (t) => {
  const detect = join(repoRoot, 'clientJS', 'src', 'i18n', 'detect.js');
  if (!existsSync(detect)) return t.skip('no clientJS in this checkout');
  const { detectLanguage } = await import(pathToFileURL(detect).href);
  for (const code of CODES) {
    // inside Telegram, no URL choice, nothing stored: the client takes the user's language_code, English when it names no enabled language
    const client = detectLanguage({ inTelegram: true, telegramLanguage: code, enabled: LANGUAGES });
    assert.equal(languageOf({ language_code: code }), client, `language_code ${JSON.stringify(code)}`);
  }
});

test('languageChain: the person\'s own language first, then the other one', () => {
  assert.deepEqual(languageChain('ru'), ['ru', 'en']);
  assert.deepEqual(languageChain('en'), ['en', 'ru']);
  assert.deepEqual(languageChain(undefined), ['en', 'ru']);
});

// ---- the merge, key by key -----------------------------------------------------------------------------------------------------------------

const texts = { name: 'N', welcome: 'RU welcome', welcomePlayOnly: 'RU play only', playButton: 'RU play', help: 'RU help', commands: [{ command: 'start', description: 'S' }] };
const message = (...lines) => ({ slots: [], texts: lines });
const data = {
  messages: {
    namePrompt: message('RU prompt'), nameTaken: message('RU taken'), nameLost: message('RU lost'), nameInvalid: message('RU invalid'), createFail: message('RU fail'),
    createDone: { slots: ['hero'], texts: ['RU done {hero}'] }, createExists: { slots: ['hero'], texts: ['RU exists {hero}'] }, nudge: message('RU nudge'), muteDone: message('RU muted'),
    buttons: { create: 'RU create', enter: 'RU enter', useName: 'RU use', random: 'RU random', allow: 'RU allow', openBot: 'RU open' },
  },
};

test('textsFor: the keys of the flow come from the overlay one by one, everything else stays Russian; the Play-only welcome falls back to the SAME language\'s welcome first', () => {
  assert.equal(textsFor(texts, {}, 'ru'), texts, 'Russian is the pack itself');
  assert.equal(textsFor(texts, { en: { welcome: 'EN' } }, 'ru'), texts, 'an overlay never touches Russian');
  assert.equal(textsFor(texts, {}, 'en'), texts, 'no overlay: the Russian pack');
  const full = textsFor(texts, { en: { welcome: 'EN welcome', welcomePlayOnly: 'EN play only', playButton: 'EN play', help: 'EN help' } }, 'en');
  assert.deepEqual({ welcome: full.welcome, welcomePlayOnly: full.welcomePlayOnly, playButton: full.playButton, help: full.help }, { welcome: 'EN welcome', welcomePlayOnly: 'EN play only', playButton: 'EN play', help: 'RU help' }, 'help is not localized');
  assert.equal(full.name, 'N');
  const noPlayOnly = textsFor(texts, { en: { welcome: 'EN welcome', playButton: 'EN play' } }, 'en');
  assert.equal(noPlayOnly.welcomePlayOnly, 'EN welcome', 'English welcome, not the Russian play-only text');
  const noButton = textsFor(texts, { en: { welcome: 'EN welcome' } }, 'en');
  assert.equal(noButton.playButton, 'RU play', 'a missing key falls back to Russian');
  const blank = textsFor(texts, { en: { welcome: '  ', playButton: '', welcomePlayOnly: 5 } }, 'en');
  assert.deepEqual([blank.welcome, blank.playButton, blank.welcomePlayOnly], ['RU welcome', 'RU play', 'RU play only'], 'a blank or wrong key counts as missing');
  assert.deepEqual(LOCAL_TEXT_KEYS, ['welcome', 'welcomePlayOnly', 'playButton']);
});

test('dataFor: the kinds and buttons of the flow come from the overlay one by one, nothing else does, and the Russian data is never changed', () => {
  const overlay = {
    namePrompt: message('EN prompt'), createDone: { slots: ['hero'], texts: ['EN done {hero}'] }, nudge: message('EN nudge, not used'),
    buttons: { create: 'EN create', random: 'EN random', allow: 'EN allow' },
  };
  const d = { ...data, translations: { en: overlay } };
  const before = JSON.stringify(d);
  assert.equal(dataFor(d, 'ru'), d, 'Russian is the data itself');
  assert.equal(dataFor(data, 'en'), data, 'no overlay: the data itself');
  const en = dataFor(d, 'en');
  assert.deepEqual(en.messages.namePrompt.texts, ['EN prompt']);
  assert.deepEqual(en.messages.createDone, { slots: ['hero'], texts: ['EN done {hero}'] });
  assert.deepEqual(en.messages.nameTaken.texts, ['RU taken'], 'a missing kind falls back to Russian');
  assert.deepEqual(en.messages.nudge.texts, ['RU nudge'], 'the nudge is not localized, whatever the overlay says');
  assert.deepEqual(en.messages.buttons, { create: 'EN create', enter: 'RU enter', useName: 'RU use', random: 'EN random', allow: 'RU allow', openBot: 'RU open' }, 'label by label; allow is not a button of the flow');
  assert.equal(JSON.stringify(d), before, 'the input is not changed');
  // a broken entry of the overlay counts as missing
  const broken = dataFor({ ...data, translations: { en: { namePrompt: { slots: [], texts: [] }, nameTaken: { slots: [], texts: [''] }, nameLost: 'x', nameInvalid: { slots: [] }, buttons: { create: ' ' } } } }, 'en');
  assert.deepEqual([broken.messages.namePrompt.texts, broken.messages.nameTaken.texts, broken.messages.nameLost.texts, broken.messages.nameInvalid.texts, broken.messages.buttons.create], [['RU prompt'], ['RU taken'], ['RU lost'], ['RU invalid'], 'RU create']);
  assert.deepEqual(LOCAL_KINDS, ['namePrompt', 'nameTaken', 'nameLost', 'nameInvalid', 'createFail', 'createDone', 'createExists']);
  assert.deepEqual(LOCAL_BUTTONS, ['create', 'enter', 'useName', 'random']);
});

test('hasOwnKind and hasWelcomeText: a language can carry a caption only when it has its OWN text for it', () => {
  const d = { ...data, translations: { en: { namePrompt: message('EN prompt'), nameTaken: { slots: [], texts: [] } } } };
  assert.equal(hasOwnKind(d, 'ru', 'namePrompt'), true);
  assert.equal(hasOwnKind(d, 'en', 'namePrompt'), true);
  assert.equal(hasOwnKind(d, 'en', 'nameTaken'), false, 'empty list');
  assert.equal(hasOwnKind(d, 'en', 'nameLost'), false, 'absent');
  assert.equal(hasOwnKind(data, 'en', 'namePrompt'), false, 'no overlay');
  assert.equal(hasOwnKind({}, 'ru', 'namePrompt'), false);
  assert.equal(hasWelcomeText(texts, true), true);
  assert.equal(hasWelcomeText({ welcome: 'EN' }, true), true);
  assert.equal(hasWelcomeText({ welcomePlayOnly: 'EN play only' }, true), false, 'with the create button only `welcome` will do');
  assert.equal(hasWelcomeText({ welcomePlayOnly: 'EN play only' }, false), true);
  assert.equal(hasWelcomeText({ playButton: 'EN' }, false), false);
  assert.equal(hasWelcomeText({ welcome: ' ' }, false), false);
  assert.equal(hasWelcomeText(undefined, false), false);
});

test('chooseWelcome: the picture and its caption go in one language: the person\'s own when it has both, else the other one, else a text message', () => {
  const gifs = { en: '/g/start.en.gif', ru: '/g/start.ru.gif' };
  const en = { en: { welcome: 'EN welcome', welcomePlayOnly: 'EN play only', playButton: 'EN play' } };
  const choose = (o) => chooseWelcome({ userLang: 'en', hasCreate: false, texts, translations: en, gifs, ...o });
  assert.deepEqual(choose({}), { lang: 'en', gif: gifs.en });
  assert.deepEqual(choose({ userLang: 'ru' }), { lang: 'ru', gif: gifs.ru });
  assert.deepEqual(choose({ userLang: 'ru', hasCreate: true }), { lang: 'ru', gif: gifs.ru });
  // a missing Russian animation: the English one with the English caption (never the English picture under the Russian caption)
  assert.deepEqual(choose({ userLang: 'ru', gifs: { en: gifs.en } }), { lang: 'en', gif: gifs.en });
  // a missing English animation: the Russian pair
  assert.deepEqual(choose({ gifs: { ru: gifs.ru } }), { lang: 'ru', gif: gifs.ru });
  // no English texts at all (no file): the Russian pair for an English person
  assert.deepEqual(choose({ translations: {} }), { lang: 'ru', gif: gifs.ru });
  // an English overlay without `welcome`: fine without the create button (the Play-only caption), not with it
  const onlyPlay = { en: { welcomePlayOnly: 'EN play only' } };
  assert.deepEqual(choose({ translations: onlyPlay }), { lang: 'en', gif: gifs.en });
  assert.deepEqual(choose({ translations: onlyPlay, hasCreate: true }), { lang: 'ru', gif: gifs.ru }, 'the create welcome has no English text: the whole message goes Russian');
  // a Russian person, no Russian animation and no English caption: no complete pair, so a text message in the person's language
  assert.deepEqual(choose({ userLang: 'ru', gifs: { en: gifs.en }, translations: {} }), { lang: 'ru', gif: null });
  assert.deepEqual(choose({ gifs: {} }), { lang: 'en', gif: null });
  assert.deepEqual(choose({ gifs: undefined }), { lang: 'en', gif: null });
});

// ---- config --------------------------------------------------------------------------------------------------------------------------------

test('the overlay of a pack file sits next to it; the animation of a language is start.<lang>.gif', () => {
  assert.equal(textsOverlayPath('en', {}), join(repoRoot, 'shared', 'bot', 'texts.en.json'));
  assert.equal(textsOverlayPath('en', { WEBRPG_BOT_TEXTS: join('x', 'my-pack.json') }), join('x', 'my-pack.en.json'));
  assert.equal(textsOverlayPath('en', { WEBRPG_BOT_TEXTS: join('x', 'noext') }), join('x', 'noext.en.json'));
  assert.equal(startGifPath('ru'), join(repoRoot, 'shared', 'bot', 'assets', 'start.ru.gif'));
  assert.equal(startGifPath('en', join('a', 'b')).endsWith(join('a', 'b', 'start.en.gif')), true);
});

// ---- the checks of the English texts pack --------------------------------------------------------------------------------------------------

const baseTexts = () => structuredClone(loadTexts(DEFAULT_TEXTS_PATH));
const overlay = () => structuredClone(loadTextsOverlay(textsOverlayPath('en')));

test('the committed texts.en.json passes with no error and no warning, against the Russian pack', () => {
  const o = overlay();
  assert.ok(o, 'shared/bot/texts.en.json exists');
  const r = validateTextsOverlay(o, baseTexts());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(Object.keys(r.counts), ['en.welcome', 'en.welcomePlayOnly', 'en.playButton']);
  assert.deepEqual(validateTexts(baseTexts()).errors, [], 'and the Russian pack still does');
});

test('validateTextsOverlay: a partial overlay is fine (warnings only); a key the Russian pack lacks, a wrong type, the limit, the HTML, Cyrillic and the trademark word are errors', () => {
  const base = baseTexts();
  const check = (o) => validateTextsOverlay(o, base);
  const errors = (o) => check(o).errors.join('\n');
  // partial: missing keys are warnings, the Russian text is used
  const partial = check({ welcome: 'EN welcome' });
  assert.deepEqual(partial.errors, []);
  assert.deepEqual(partial.warnings, ['texts.en.json: "playButton" is missing: the Russian text is used'], 'welcomePlayOnly is optional, playButton is not');
  assert.deepEqual(check({}).warnings.length, 2, 'welcome and playButton');
  // keys that are not the flow's
  assert.deepEqual(check({ welcome: 'EN', playButton: 'EN', help: 'EN help' }).warnings, ['texts.en.json: "help" is not used (only welcome, welcomePlayOnly, playButton are localized)']);
  assert.match(errors({ welcome: 'EN', playButton: 'EN', bogus: 'x' }), /texts\.en\.json: "bogus" is not a key of texts\.json/);
  // type, emptiness, limits
  assert.match(errors({ welcome: 5 }), /en\.welcome: not a string/);
  assert.match(errors({ welcome: '  ' }), /en\.welcome: empty/);
  assert.match(errors({ welcome: 'x'.repeat(1001) }), /en\.welcome: 1001 characters, limit 1000/);
  assert.equal(errors({ welcome: 'x'.repeat(1000), playButton: 'EN' }), '', 'exactly the limit is accepted');
  assert.match(errors({ welcomePlayOnly: 'x'.repeat(1001), welcome: 'EN', playButton: 'EN' }), /en\.welcomePlayOnly: 1001 characters, limit 1000/);
  assert.match(errors({ playButton: 'x'.repeat(65), welcome: 'EN' }), /en\.playButton: 65 characters, limit 64/);
  // HTML (welcome and welcomePlayOnly are HTML captions; the button label is plain)
  assert.match(errors({ welcome: '<b>open', playButton: 'EN' }), /en\.welcome: unclosed <b>/);
  assert.match(errors({ welcome: 'Tom & Jerry', playButton: 'EN' }), /en\.welcome: a bare "&"/);
  assert.match(errors({ welcome: 'EN', welcomePlayOnly: '<script>x</script>', playButton: 'EN' }), /en\.welcomePlayOnly: unsupported HTML tag <script>/);
  // the trademark word
  assert.match(errors({ welcome: 'A Lineage clone', playButton: 'EN' }), /en\.welcome: contains "Lineage"/);
  // an overlay that is not an object
  for (const bad of [null, 'text', 7, []]) assert.deepEqual(check(bad).errors, ['texts.en.json: not an object'], JSON.stringify(bad));
});

test('loadTextsOverlay: a missing file is null, a file that is not JSON throws naming the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'overlay-test-'));
  try {
    assert.equal(loadTextsOverlay(join(dir, 'nope.en.json')), null);
    writeFileSync(join(dir, 'bad.en.json'), '{ not json');
    assert.throws(() => loadTextsOverlay(join(dir, 'bad.en.json')), /bad\.en\.json/);
    writeFileSync(join(dir, 'ok.en.json'), '{ "welcome": "EN" }');
    assert.deepEqual(loadTextsOverlay(join(dir, 'ok.en.json')), { welcome: 'EN' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- how the bot loads the English files ---------------------------------------------------------------------------------------------------

test('loadTranslations: a valid overlay is used, a missing, broken or invalid one is left out with ONE log line each, and the bot goes on', () => {
  const dir = mkdtempSync(join(tmpdir(), 'translations-test-'));
  const env = { WEBRPG_BOT_TEXTS: join(dir, 'pack.json') };
  try {
    const base = baseTexts();
    writeFileSync(join(dir, 'pack.json'), JSON.stringify(base));
    const logs = [];
    const run = () => { logs.length = 0; return loadTranslations({ texts: base, env, log: (l) => logs.push(l) }); };
    assert.deepEqual(run(), {}, 'no file');
    assert.equal(logs.length, 1);
    assert.match(logs[0], /pack\.en\.json: en players get the Russian welcome/);
    writeFileSync(join(dir, 'pack.en.json'), '{ not json');
    assert.deepEqual(run(), {});
    assert.match(logs[0], /pack\.en\.json not loaded .*en players get the Russian welcome/);
    writeFileSync(join(dir, 'pack.en.json'), JSON.stringify({ welcome: '<b>open', playButton: 'Play' }));
    assert.deepEqual(run(), {});
    assert.match(logs[0], /is not valid \(1 error\(s\), the first: en\.welcome: unclosed <b>\)/);
    const good = { welcome: 'EN welcome', welcomePlayOnly: 'EN play only', playButton: 'Play' };
    writeFileSync(join(dir, 'pack.en.json'), JSON.stringify(good));
    assert.deepEqual(run(), { en: good });
    assert.deepEqual(logs, [], 'a good overlay says nothing');
    // the real pack
    assert.deepEqual(Object.keys(loadTranslations({ log: (l) => logs.push(l) })), ['en']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('loadEngagementData reads messages.en.json when it is there; loadEngagement leaves a wrong overlay out and keeps the Russian engagement running', () => {
  const dir = mkdtempSync(join(tmpdir(), 'engagement-translations-'));
  try {
    cpSync(DEFAULT_DATA_DIR, dir, { recursive: true });
    const logs = [];
    const run = () => { logs.length = 0; return loadEngagement({ dir, log: (l) => logs.push(l) }); };
    const loaded = run();
    assert.ok(loaded && Object.keys(loaded.translations).join() === 'en', 'the committed overlay is loaded with the data');
    assert.deepEqual(logs, []);
    // no file: no key
    rmSync(join(dir, 'messages.en.json'));
    assert.equal('translations' in loadEngagementData(dir), false);
    assert.equal('translations' in run(), false);
    assert.deepEqual(logs, []);
    // an overlay with an error (a Cyrillic letter in an English caption): the engagement runs, without the overlay
    cpSync(join(DEFAULT_DATA_DIR, 'messages.en.json'), join(dir, 'messages.en.json'));
    const en = loadEngagementData(dir).translations.en;
    en.namePrompt.texts[0] = 'Type a name or pick one из the suggestions';
    writeFileSync(join(dir, 'messages.en.json'), JSON.stringify(en));
    const withBad = run();
    assert.ok(withBad, 'the Russian engagement still runs');
    assert.equal('translations' in withBad, false);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /the translations of the engagement data are not valid \(1 error\(s\), the first: messages\.en\.namePrompt\.texts\[0\]: Cyrillic letters/);
    // a file that is not JSON: the loader throws naming it, and loadEngagement stops the engagement as for any broken file
    writeFileSync(join(dir, 'messages.en.json'), '{ not json');
    assert.equal(run(), null);
    assert.match(logs[0], /messages\.en\.json/);
    // a broken RUSSIAN file still stops everything
    cpSync(join(DEFAULT_DATA_DIR, 'messages.en.json'), join(dir, 'messages.en.json'));
    const ru = loadEngagementData(dir).messages;
    delete ru.createFail;
    writeFileSync(join(dir, 'messages.json'), JSON.stringify(ru));
    assert.equal(run(), null);
    assert.match(logs[0], /not valid .*messages\.createFail: missing/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the committed engagement data with its English overlay validates with no error and no warning, and every kind and label of the flow is translated', () => {
  const d = loadEngagementData(DEFAULT_DATA_DIR);
  const r = validateEngagementData(d);
  assert.deepEqual([r.errors, r.warnings], [[], []]);
  for (const kind of LOCAL_KINDS) assert.equal(hasOwnKind(d, 'en', kind), true, `English ${kind}`);
  for (const key of LOCAL_BUTTONS) assert.ok(d.translations.en.buttons[key], `English label ${key}`);
  assert.deepEqual(validateTranslations({ messages: d.messages }), { errors: [], warnings: [], counts: {} }, 'no overlay: nothing to check');
});
