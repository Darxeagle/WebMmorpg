// The first message and the name step (brief .claude/design/first-message/BRIEF.md): /start is ONE animation with the welcome as its caption and, when the game
// server says `canCreate`, a create button; a create tap turns that message into a PICTURE of the name window with the first proposed name typed in (the bold name
// in the caption, the buttons "use this" and "random"); "random" edits it again; a taken or invalid name gets its reason and a fresh picture; every failure of a
// picture falls back to the text of before. Everything runs against the fake Telegram and the stub game server: nothing reaches a real Telegram, no token, no secret.
// The pictures are made by a fake renderer here (its bytes name the name it was asked for); the real renderer has its own tests (name-picture.test.mjs).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { runBot } from '../bot.mjs';
import { CAPTION_LIMIT, renderNameStep } from '../engagement.mjs';
import { loadNamePictures } from '../namePicture.mjs';
import { createServerApi } from '../serverApi.mjs';
import { createApi } from '../telegram.mjs';
import { callbackQuery, privateMessage, startFakeTelegram } from './fakeTelegram.mjs';
import { sampleCreateHero, sampleNameOptions, startStubGameServer } from './stubGameServer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const URL_ = 'https://example.test/play/';
const ENTER_URL = 'https://example.test/play/?enter=1';
const texts = {
  name: 'Name', shortDescription: 'short', description: 'long', welcome: '<b>Hi</b> there', playButton: 'Go', help: '<i>help</i>',
  commands: [{ command: 'start', description: 'S' }, { command: 'play', description: 'Open it' }, { command: 'help', description: 'H' }, { command: 'notify', description: 'N' }],
  menuButtonText: 'Go', miniApp: { title: 't', description: 'd', shortName: 'play' }, pitch: 'p',
};
const data = {
  messages: {
    nudge: { slots: [], texts: ['nudge-0'] },
    createDone: { slots: ['hero'], texts: ['done-0 <b>{hero}</b>', 'done-1 <b>{hero}</b>'] },
    createExists: { slots: ['hero'], texts: ['exists-0 <b>{hero}</b>', 'exists-1 <b>{hero}</b>'] },
    createFail: { slots: [], texts: ['failed'] },
    muteDone: { slots: [], texts: ['muted-0', 'muted-1'] },
    unmuteDone: { slots: [], texts: ['unmuted-0', 'unmuted-1'] },
    namePrompt: { slots: [], texts: ['name-prompt'] },
    nameTaken: { slots: [], texts: ['name-taken'] },
    nameInvalid: { slots: [], texts: ['name-invalid'] },
    nameLost: { slots: [], texts: ['name-lost'] },
    buttons: { create: 'Create', enter: 'Enter', useName: 'Use this', random: 'Random', allow: 'Allow', openBot: 'Open' },
  },
  rules: {},
  names: {},
};
// The person of most tests is a Russian-speaking one: the base language, whose texts and pictures are the Russian files themselves (the English flow has its own tests at the end).
const PERSON = { id: 77, username: 'alice', first_name: 'Maksim', language_code: 'ru' };
const NAMES = sampleNameOptions.options.names; // Maksim, Maksimor, Thorgrim
const FAST = [5, 5, 5];
const GIF = Buffer.alloc(300, 7); // stands in for start.en.gif: the fake Telegram does not look inside
const GIF_RU = Buffer.alloc(320, 9); // and for start.ru.gif
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for a condition');
    await nap(10);
  }
};

/** A renderer whose picture is the text `PNG:<name>`: a test reads from the uploaded bytes which name was drawn. `fail` makes every draw fail. */
function fakePicture({ fail = null, prefix = 'PNG' } = {}) {
  const rendered = [];
  return { rendered, async render(name) { rendered.push(name); if (fail) throw new Error(fail); return Buffer.from(`${prefix}:${name}`); } };
}
const drawn = (call) => call.files.photo.data.toString();

const tmp = mkdtempSync(join(tmpdir(), 'first-message-test-'));
const GIF_PATH = join(tmp, 'start.en.gif');
const GIF_PATH_RU = join(tmp, 'start.ru.gif');
writeFileSync(GIF_PATH, GIF);
writeFileSync(GIF_PATH_RU, GIF_RU);
const GIFS = { en: GIF_PATH, ru: GIF_PATH_RU };
test.after(() => rmSync(tmp, { recursive: true, force: true }));

/** The caption and keyboard of the name step as the player must see them. */
const captionOf = (text, name) => `${text}\n\n<b>${name}</b>`;
const stepKeyboard = (name) => ({ inline_keyboard: [[{ text: 'Use this', callback_data: `name:${name}` }], [{ text: 'Random', callback_data: 'random' }]] });
const textRows = (names) => ({ inline_keyboard: names.map((n) => [{ text: n, callback_data: `name:${n}` }]) });
const WELCOME_PLAY = [[{ text: 'Go', web_app: { url: URL_ } }]];
const WELCOME_BOTH = [...WELCOME_PLAY, [{ text: 'Create', callback_data: 'create' }]];

/** Runs the service (fake Telegram + the given stub game server) until `body` is done, then stops it; returns the log lines. */
async function withBot({ game, updates = [], engagement, startGifs = GIFS, startAskMs = 1500, setup, retryDelaysMs = FAST, picture = fakePicture(), pictures, pack = texts, translations = {}, dataset = data }, body) {
  const fake = await startFakeTelegram();
  const ac = new AbortController();
  const logs = [];
  try {
    setup?.(fake);
    for (const u of updates) fake.push(u);
    const serverApi = game && createServerApi({ baseUrl: game.base, secret: game.secret });
    const done = runBot({
      api: createApi({ token: fake.token, base: fake.base }), texts: pack, url: URL_, log: (l) => logs.push(l), signal: ac.signal, pollSeconds: 1, serverApi, retryDelaysMs,
      engagement: engagement ?? { data: dataset, namePictures: pictures ?? { ru: picture, en: picture }, sendGapMs: 10 }, startGifs, translations, startAskMs,
    });
    await body({ fake, logs, picture, pictures });
    ac.abort();
    await done;
    const all = logs.join('\n');
    assert.ok(!all.includes(fake.token), 'the token is never logged');
    if (game) assert.ok(!all.includes(game.secret), 'the secret is never logged');
    return logs;
  } finally { ac.abort(); await fake.close(); }
}
async function withGame(options, body) {
  const game = await startStubGameServer();
  try { return await body(game); } finally { await game.close(); options?.release?.(); }
}
const callsOf = (fake, method) => fake.calls.filter((c) => c.method === method);
const bodies = (game, path) => game.on(`/internal/bot/${path}`).map((r) => r.body);
const createdAs = (body) => ({ ok: true, created: true, heroName: body.name });
const createTap = (id, over = {}) => callbackQuery(id, 'create', { from: PERSON, ...over });
const nameTap = (id, name, over = {}) => callbackQuery(id, `name:${name}`, { from: PERSON, ...over });
const typed = (id, text) => privateMessage(id, text, 'private', PERSON);

// ---- /start: ONE animation ------------------------------------------------------------------------------------------------------------------

test('/start: the server says canCreate, so ONE sendAnimation goes out: the GIF, the welcome as HTML caption, the Play web_app button and the create button; no text message', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    const logs = await withBot({ game, updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      await fake.waitFor('getUpdates', 2);
      const sent = callsOf(fake, 'sendAnimation');
      assert.equal(sent.length, 1, 'exactly one animation');
      assert.deepEqual(sent[0].params, { chat_id: 77, caption: texts.welcome, parse_mode: 'HTML', reply_markup: { inline_keyboard: WELCOME_BOTH } });
      assert.deepEqual(Object.keys(sent[0].files), ['animation']);
      assert.equal(sent[0].files.animation.filename, 'start.ru.gif', 'a Russian-speaking person gets the Russian animation');
      assert.equal(sent[0].files.animation.type, 'image/gif');
      assert.ok(sent[0].files.animation.data.equals(GIF_RU), 'the bytes of the file');
      assert.equal(callsOf(fake, 'sendMessage').length, 0, 'the welcome is not also sent as text');
    });
    assert.deepEqual(bodies(game, 'started'), [{ telegramId: 77, username: 'alice' }], 'the Start is reported once, by the same call that asked');
    assert.ok(logs.includes('started -> game server'));
    assert.ok(logs.includes('/start -> sendAnimation'), logs.join(' | '));
  });
});

test('/start: canCreate false, missing, a failing server or a late answer: the animation goes out with the Play button only, and the Start is still reported', { timeout: 30000 }, async () => {
  const scenarios = {
    'canCreate false': (game) => game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: false }),
    'no canCreate field (a server that predates it)': (game) => game.setStartedAnswer({ reachable: true, firstStart: true }),
    'canCreate is not a boolean': (game) => game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: 'true' }),
    'a server error': (game) => game.failNext(503, 1, '/internal/bot/started'),
  };
  for (const [name, arrange] of Object.entries(scenarios)) {
    await withGame({}, async (game) => {
      arrange(game);
      await withBot({ game, updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake }) => {
        await fake.waitFor('sendAnimation', 1);
        await game.waitFor('/internal/bot/started', name === 'a server error' ? 2 : 1); // the failed attempt is retried in the background
        assert.deepEqual(callsOf(fake, 'sendAnimation')[0].params.reply_markup, { inline_keyboard: WELCOME_PLAY }, name);
        assert.equal(callsOf(fake, 'sendMessage').length, 0, name);
      });
    });
  }

  // A server that does not answer in time: the welcome waits startAskMs, no longer, and goes out without the button; the Start is retried in the background.
  let release;
  const gate = new Promise((r) => { release = r; });
  await withGame({ release }, async (game) => {
    game.setStartedAnswer(async () => { await gate; return { reachable: true, firstStart: true, canCreate: true }; });
    const t0 = Date.now();
    const logs = await withBot({ game, startAskMs: 200, updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      const waited = Date.now() - t0;
      assert.ok(waited >= 150 && waited < 3000, `the welcome waited ${waited} ms`);
      assert.deepEqual(callsOf(fake, 'sendAnimation')[0].params.reply_markup, { inline_keyboard: WELCOME_PLAY });
      release();
      await game.waitFor('/internal/bot/started', 2); // the timed-out attempt is retried
    });
    assert.ok(logs.some((l) => /^started: the welcome goes without the create button/.test(l)), logs.join(' | '));
  });
});

test('/start without a game server (no secret) or with unusable engagement data: the welcome goes out as the animation with the Play button only, whatever the server would say', { timeout: 20000 }, async () => {
  await withBot({ game: undefined, updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 1);
    assert.deepEqual(callsOf(fake, 'sendAnimation')[0].params.reply_markup, { inline_keyboard: WELCOME_PLAY });
  });
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    // no data: a tap on the create button would do nothing, so the button is not offered
    await withBot({ game, engagement: { sendGapMs: 10 }, updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      assert.deepEqual(callsOf(fake, 'sendAnimation')[0].params.reply_markup, { inline_keyboard: WELCOME_PLAY });
    });
  });
});

test('/start without the animation: a missing file, a Telegram refusal or a caption over 1024 characters falls back to the text message with the same keyboard', { timeout: 30000 }, async () => {
  // no file
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    const logs = await withBot({ game, startGifs: { ru: join(tmp, 'nope.gif') }, updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      assert.deepEqual(callsOf(fake, 'sendMessage')[0].params, {
        chat_id: 77, text: texts.welcome, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: WELCOME_BOTH },
      });
      assert.equal(callsOf(fake, 'sendAnimation').length, 0, 'nothing to upload');
    });
    assert.ok(logs.some((l) => /^welcome animation not sent \(ENOENT\)/.test(l)), logs.join(' | '));
    assert.ok(logs.includes('/start -> sendMessage'));
  });
  // no gif configured at all: as before
  await withBot({ game: undefined, startGifs: {}, updates: [privateMessage(11, '/start', 'private', PERSON)] }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 1);
    assert.equal(callsOf(fake, 'sendAnimation').length, 0);
    assert.deepEqual(callsOf(fake, 'sendMessage')[0].params.reply_markup, { inline_keyboard: WELCOME_PLAY });
  });
  // Telegram refuses the animation
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    await withBot({ game, setup: (fake) => fake.failWith('sendAnimation', { code: 400, description: 'Bad Request: wrong file type' }), updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake, logs }) => {
      await fake.waitFor('sendMessage', 1);
      assert.equal(callsOf(fake, 'sendAnimation').length, 1, 'tried once');
      assert.deepEqual(callsOf(fake, 'sendMessage')[0].params.reply_markup, { inline_keyboard: WELCOME_BOTH }, 'the same keyboard');
      assert.ok(logs.some((l) => /^welcome animation not sent \(400\)/.test(l)));
    });
  });
  // a caption Telegram would refuse is not even tried
  const long = { ...texts, welcome: `<b>x</b>${'y'.repeat(CAPTION_LIMIT)}` };
  const fake = await startFakeTelegram();
  try {
    fake.push(privateMessage(12, '/start', 'private', PERSON));
    const ac = new AbortController();
    const done = runBot({ api: createApi({ token: fake.token, base: fake.base }), texts: long, url: URL_, log: () => {}, signal: ac.signal, pollSeconds: 1, startGifs: GIFS });
    await fake.waitFor('sendMessage', 1);
    ac.abort();
    await done;
    assert.equal(callsOf(fake, 'sendAnimation').length, 0, 'a long welcome is a text message');
    assert.equal(callsOf(fake, 'sendMessage')[0].params.text, long.welcome);
  } finally { await fake.close(); }
});

test('/start again sends the animation by its file_id (no second upload); a file_id Telegram refuses is dropped and the file is uploaded again', { timeout: 20000 }, async () => {
  await withBot({ game: undefined, updates: [privateMessage(10, '/start', 'private', PERSON), privateMessage(11, '/start', 'private', { id: 78 })] }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 2);
    const [first, second] = callsOf(fake, 'sendAnimation');
    assert.ok(first.files?.animation, 'the first one uploads the file');
    assert.equal(second.files, undefined, 'the second one does not');
    assert.match(second.params.animation, /^ANIMATION-\d+$/, 'it sends the id Telegram gave');
    assert.equal(second.params.chat_id, 77, 'chat_id of the second Start (privateMessage always writes in chat 77)');
  });
  // a refused id: the fake refuses an id it never issued, so a stale id after a "restart" is the same thing
  const fake = await startFakeTelegram();
  try {
    const ac = new AbortController();
    const logs = [];
    fake.push(privateMessage(10, '/start', 'private', PERSON));
    const done = runBot({ api: createApi({ token: fake.token, base: fake.base }), texts, url: URL_, log: (l) => logs.push(l), signal: ac.signal, pollSeconds: 1, startGifs: GIFS });
    await fake.waitFor('sendAnimation', 1);
    fake.failWith('sendAnimation', { code: 400, description: 'Bad Request: wrong file identifier/HTTP URL specified' }, 1); // the next call, by id, is refused
    fake.push(privateMessage(11, '/start', 'private', PERSON));
    await fake.waitFor('sendAnimation', 3); // refused by id, then uploaded again
    ac.abort();
    await done;
    const calls = callsOf(fake, 'sendAnimation');
    assert.equal(typeof calls[1].params.animation, 'string');
    assert.ok(calls[2].files?.animation, 'uploaded again');
    assert.ok(logs.some((l) => /^sendAnimation by file_id failed/.test(l)));
    assert.equal(callsOf(fake, 'sendMessage').length, 0, 'the welcome still came as an animation');
  } finally { await fake.close(); }
});

test('welcomePlayOnly: the caption matches the keyboard: `welcome` with the create button, `welcomePlayOnly` (when the pack has it) with the Play button only', { timeout: 40000 }, async () => {
  const pack = { ...texts, welcomePlayOnly: '<b>Just play</b>' };
  const start = (id = 10) => [privateMessage(id, '/start', 'private', PERSON)];
  const captionAndKeys = (fake) => { const p = callsOf(fake, 'sendAnimation')[0].params; return [p.caption, p.reply_markup.inline_keyboard]; };

  // canCreate true: the welcome that may talk about the create button, both buttons
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    await withBot({ game, pack, updates: start() }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      assert.deepEqual(captionAndKeys(fake), [pack.welcome, WELCOME_BOTH]);
    });
  });
  // canCreate false, missing, not a boolean, a failing server: welcomePlayOnly, the Play button only
  const scenarios = {
    'canCreate false': (game) => game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: false }),
    'no canCreate field': (game) => game.setStartedAnswer({ reachable: true, firstStart: true }),
    'canCreate is not a boolean': (game) => game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: 'true' }),
    'a server error': (game) => game.failNext(503, 1, '/internal/bot/started'),
  };
  for (const [name, arrange] of Object.entries(scenarios)) {
    await withGame({}, async (game) => {
      arrange(game);
      await withBot({ game, pack, updates: start() }, async ({ fake }) => {
        await fake.waitFor('sendAnimation', 1);
        assert.deepEqual(captionAndKeys(fake), [pack.welcomePlayOnly, WELCOME_PLAY], name);
      });
    });
  }
  // no game server at all, and a server that says yes while the bot could not serve the tap (no engagement data): no create button, so the Play-only text
  await withBot({ game: undefined, pack, updates: start() }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 1);
    assert.deepEqual(captionAndKeys(fake), [pack.welcomePlayOnly, WELCOME_PLAY], 'no game server');
  });
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    await withBot({ game, pack, engagement: { sendGapMs: 10 }, updates: start() }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      assert.deepEqual(captionAndKeys(fake), [pack.welcomePlayOnly, WELCOME_PLAY], 'canCreate true but the create button cannot be served');
    });
  });
  // the text fallback (no animation) carries the same text and keyboard
  await withBot({ game: undefined, pack, startGifs: {}, updates: start() }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 1);
    const p = callsOf(fake, 'sendMessage')[0].params;
    assert.deepEqual([p.text, p.reply_markup.inline_keyboard], [pack.welcomePlayOnly, WELCOME_PLAY]);
  });
  // a pack without the key, or with a blank one: `welcome` for both keyboards, as before
  for (const blank of [undefined, '', '   ']) {
    await withBot({ game: undefined, pack: blank === undefined ? texts : { ...texts, welcomePlayOnly: blank }, updates: start() }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      assert.deepEqual(captionAndKeys(fake), [texts.welcome, WELCOME_PLAY], `welcomePlayOnly ${JSON.stringify(blank)}`);
    });
  }
  // the 1024-character caption rule applies to the text that is actually sent
  const long = { ...pack, welcomePlayOnly: `<b>x</b>${'y'.repeat(CAPTION_LIMIT)}` };
  await withBot({ game: undefined, pack: long, updates: start() }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 1);
    assert.equal(callsOf(fake, 'sendAnimation').length, 0, 'a long welcomePlayOnly is a text message');
    assert.equal(callsOf(fake, 'sendMessage')[0].params.text, long.welcomePlayOnly);
  });
});

test('/play and /help stay text messages with the Play button, and a group /start gets nothing, even with the animation configured', { timeout: 20000 }, async () => {
  await withBot({ game: undefined, updates: [privateMessage(10, '/play'), privateMessage(11, '/help'), privateMessage(12, '/start', 'supergroup'), privateMessage(13, 'chatter')] }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 2);
    await fake.waitFor('getUpdates', 2);
    assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => c.params.text), ['Open it', texts.help]);
    assert.equal(callsOf(fake, 'sendAnimation').length, 0);
    assert.deepEqual(callsOf(fake, 'sendMessage')[0].params.reply_markup, { inline_keyboard: WELCOME_PLAY });
  });
});

// ---- the name step: the pure part -----------------------------------------------------------------------------------------------------------

test('renderNameStep: the caption is the text of the kind, an empty line and the name in <b>, HTML-escaped; two buttons, use-this carries the name', () => {
  const ok = (over = {}) => renderNameStep({ data, kind: 'namePrompt', telegramId: 77, name: 'Maksim', ...over });
  assert.deepEqual(ok(), { ok: true, caption: 'name-prompt\n\n<b>Maksim</b>', rows: stepKeyboard('Maksim').inline_keyboard });
  for (const [kind, text] of [['nameTaken', 'name-taken'], ['nameInvalid', 'name-invalid'], ['nameLost', 'name-lost']]) assert.equal(ok({ kind }).caption, `${text}\n\n<b>Maksim</b>`, kind);
  assert.equal(ok({ name: 'A&B' }).caption, 'name-prompt\n\n<b>A&amp;B</b>', 'escaped');
  assert.equal(ok({ name: 'A&B' }).rows[0][0].callback_data, 'name:A&B', 'the button carries the name as it is');
  assert.match(ok({ kind: 'createDone' }).reason, /not a name message kind/);
  for (const bad of ['', 5, null, 'two words', 'x'.repeat(49), 'é'.repeat(40)]) assert.equal(ok({ name: bad }).ok, false, JSON.stringify(bad));
  const noLabel = (key) => ({ ...data, messages: { ...data.messages, buttons: { ...data.messages.buttons, [key]: '' } } });
  assert.match(ok({ data: noLabel('useName') }).reason, /no label for the buttons useName and random/);
  assert.match(ok({ data: noLabel('random') }).reason, /no label for the buttons useName and random/);
  assert.equal(ok({ data: null }).ok, false);
  const huge = { ...data, messages: { ...data.messages, namePrompt: { slots: [], texts: ['x'.repeat(CAPTION_LIMIT)] } } };
  assert.match(ok({ data: huge }).reason, /the caption is \d+ characters, Telegram allows 1024 for a picture/);
});

// ---- the name step: the flow ----------------------------------------------------------------------------------------------------------------

test('a create tap on the welcome animation: the SAME message becomes the photo of the first proposed name (editMessageMedia), with the bold name in the caption and the two buttons; one edit, no new message', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    const logs = await withBot({ game, updates: [createTap(20, { kind: 'animation', messageId: 600 })] }, async ({ fake, picture }) => {
      await fake.waitFor('editMessageMedia', 1);
      await fake.waitFor('getUpdates', 2);
      assert.deepEqual(fake.calls.filter((c) => ['answerCallbackQuery', 'editMessageMedia'].includes(c.method)).map((c) => c.method), ['answerCallbackQuery', 'editMessageMedia'], 'answered first');
      const edit = callsOf(fake, 'editMessageMedia');
      assert.equal(edit.length, 1);
      assert.deepEqual(edit[0].params, {
        chat_id: 77, message_id: 600,
        media: { type: 'photo', media: 'attach://photo', caption: captionOf('name-prompt', 'Maksim'), parse_mode: 'HTML' },
        reply_markup: stepKeyboard('Maksim'),
      });
      assert.equal(drawn(edit[0]), 'PNG:Maksim', 'the picture of the FIRST proposed name');
      assert.equal(edit[0].files.photo.type, 'image/png');
      assert.deepEqual(picture.rendered, ['Maksim']);
      assert.equal(callsOf(fake, 'sendMessage').length + callsOf(fake, 'sendPhoto').length, 0, 'no new message');
      assert.equal(callsOf(fake, 'editMessageReplyMarkup').length, 0, 'the edited message keeps the new keyboard');
    });
    assert.deepEqual(bodies(game, 'name-options'), [{ telegramId: 77, firstName: 'Maksim', username: 'alice' }], 'the hints are the tap\'s profile');
    assert.equal(game.on('/internal/bot/create-hero').length, 0, 'no hero yet');
    assert.ok(logs.some((l) => /namePrompt \(picture, editMessageMedia\)/.test(l)), logs.join(' | '));
  });
});

test('a create tap on a text message (a nudge) cannot turn it into a picture: it loses its buttons and a NEW photo message carries the step', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    await withBot({ game, updates: [createTap(20, { kind: 'text', messageId: 500 })] }, async ({ fake }) => {
      await fake.waitFor('sendPhoto', 1);
      await fake.waitFor('editMessageReplyMarkup', 1);
      assert.equal(callsOf(fake, 'editMessageMedia').length, 0, 'a text message is not edited into media');
      const photo = callsOf(fake, 'sendPhoto');
      assert.equal(photo.length, 1);
      assert.deepEqual(photo[0].params, { chat_id: 77, caption: captionOf('name-prompt', 'Maksim'), parse_mode: 'HTML', reply_markup: stepKeyboard('Maksim') });
      assert.equal(drawn(photo[0]), 'PNG:Maksim');
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params), [{ chat_id: 77, message_id: 500, reply_markup: { inline_keyboard: [] } }], 'the nudge');
    });
  });
});

test('random: asks the server WITHOUT the profile, takes a name that is not the shown one, and edits the same message again with the new picture and caption', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.setNameOptionsAnswer({ ok: true, names: ['Thorgrim', 'Maksim', 'Kaelwen'] });
    await withBot({ game, updates: [callbackQuery(30, 'random', { from: PERSON, kind: 'photo', messageId: 700, shown: 'Thorgrim' })] }, async ({ fake, picture }) => {
      await fake.waitFor('editMessageMedia', 1);
      await fake.waitFor('getUpdates', 2);
      const edit = callsOf(fake, 'editMessageMedia')[0];
      assert.equal(edit.params.message_id, 700, 'the same message');
      assert.equal(edit.params.media.caption, captionOf('name-prompt', 'Maksim'), 'not Thorgrim, the one on the picture now');
      assert.deepEqual(edit.params.reply_markup, stepKeyboard('Maksim'));
      assert.equal(drawn(edit), 'PNG:Maksim');
      assert.deepEqual(picture.rendered, ['Maksim']);
      assert.equal(callsOf(fake, 'editMessageReplyMarkup').length, 0);
    });
    assert.deepEqual(bodies(game, 'name-options'), [{ telegramId: 77 }], 'no firstName, no username: random names');
  });
});

test('random from the welcome flow: the name shown is never offered again, case ignored; no shown name means the first of the three', { timeout: 20000 }, async () => {
  const cases = [
    [['Maksim', 'Maksimor', 'Thorgrim'], 'Maksim', 'Maksimor'],
    [['MAKSIM', 'Maksimor', 'Thorgrim'], 'maksim', 'Maksimor'],
    [['Maksim', 'Maksimor', 'Thorgrim'], 'Maksimor', 'Maksim'],
    [['Maksim', 'Maksimor', 'Thorgrim'], null, 'Maksim'],
  ];
  for (const [names, shown, expected] of cases) {
    await withGame({}, async (game) => {
      game.setNameOptionsAnswer({ ok: true, names });
      await withBot({ game, updates: [callbackQuery(30, 'random', { from: PERSON, kind: 'photo', messageId: 700, ...(shown ? { shown } : {}) })] }, async ({ fake }) => {
        await fake.waitFor('editMessageMedia', 1);
        assert.equal(callsOf(fake, 'editMessageMedia')[0].params.media.caption, captionOf('name-prompt', expected), `shown ${shown}`);
      });
    });
  }
});

test('use this: the tap carries the name, reaches create-hero with exactly that name, createDone with the Enter button comes, and the picture message loses its buttons', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.setCreateHeroAnswer(createdAs);
    await withBot({ game, updates: [nameTap(40, 'Maksimor', { kind: 'photo', messageId: 700, shown: 'Maksimor' })] }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      await nap(50);
      assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => c.params.text), ['done-1 <b>Maksimor</b>']);
      assert.deepEqual(callsOf(fake, 'sendMessage')[0].params.reply_markup, { inline_keyboard: [[{ text: 'Enter', web_app: { url: ENTER_URL } }]] });
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params), [{ chat_id: 77, message_id: 700, reply_markup: { inline_keyboard: [] } }]);
    });
    assert.deepEqual(bodies(game, 'create-hero'), [{ telegramId: 77, username: 'alice', name: 'Maksimor' }]);
  });
});

test('the whole way: Start, create, random, use this: one message becomes the step and is edited, and the hero is made with the name on the last picture', { timeout: 30000 }, async () => {
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    game.setCreateHeroAnswer(createdAs);
    game.setNameOptionsAnswer((body) => ({ ok: true, names: body.firstName ? ['Maksim', 'Maksimor', 'Thorgrim'] : ['Kaelwen', 'Thorgrim', 'Brunhild'] }));
    await withBot({ game, updates: [privateMessage(10, '/start', 'private', PERSON)] }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      const shownMessage = 700; // the fake numbers the first media message 700
      fake.push(createTap(11, { kind: 'animation', messageId: shownMessage }));
      await fake.waitFor('editMessageMedia', 1);
      fake.push(callbackQuery(12, 'random', { from: PERSON, kind: 'photo', messageId: shownMessage, shown: 'Maksim' }));
      await fake.waitFor('editMessageMedia', 2);
      const second = callsOf(fake, 'editMessageMedia')[1];
      assert.equal(drawn(second), 'PNG:Kaelwen');
      fake.push(nameTap(13, 'Kaelwen', { kind: 'photo', messageId: shownMessage, shown: 'Kaelwen' }));
      await fake.waitFor('editMessageReplyMarkup', 1);
      await nap(50);
      assert.deepEqual(callsOf(fake, 'editMessageMedia').map((c) => c.params.message_id), [shownMessage, shownMessage]);
      assert.equal(callsOf(fake, 'sendPhoto').length, 0);
    });
    assert.deepEqual(bodies(game, 'create-hero'), [{ telegramId: 77, username: 'alice', name: 'Kaelwen' }]);
    assert.deepEqual(bodies(game, 'name-options'), [{ telegramId: 77, firstName: 'Maksim', username: 'alice' }, { telegramId: 77 }]);
  });
});

test('a name typed while the step waits creates the hero, trimmed; the step message loses its buttons', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.setCreateHeroAnswer(createdAs);
    await withBot({ game, updates: [createTap(20, { kind: 'animation', messageId: 600 }), typed(21, '  Bobby_The ')] }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      await nap(50);
      assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => c.params.text), ['done-1 <b>Bobby_The</b>']);
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [600], 'the edited animation message was the step');
    });
    assert.deepEqual(bodies(game, 'create-hero'), [{ telegramId: 77, username: 'alice', name: 'Bobby_The' }]);
    assert.deepEqual(game.requests.map((r) => r.path).filter((p) => p !== '/internal/bot/due'), ['/internal/bot/name-options', '/internal/bot/create-hero']);
  });
});

test('a typed name that is taken or invalid: its reason and a fresh proposal on a NEW photo message; the old step loses its buttons; the wait goes on', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    let attempts = 0;
    game.setCreateHeroAnswer((body) => {
      attempts++;
      if (attempts === 1) return sampleCreateHero.nameTaken;
      if (attempts === 2) return sampleCreateHero.nameInvalid;
      return createdAs(body);
    });
    let options = 0;
    game.setNameOptionsAnswer(() => ({ ok: true, names: [['Maksim', 'Maksimor', 'Thorgrim'], ['Kaelwen', 'Thorgrim', 'Brunhild'], ['Brunhild', 'Kaelwen', 'Thorgrim']][options++] }));
    await withBot({ game, updates: [createTap(20, { kind: 'animation', messageId: 600 }), typed(21, 'Taken_One'), typed(22, 'bad name!'), typed(23, 'Free_One')] }, async ({ fake }) => {
      await game.waitFor('/internal/bot/create-hero', 3);
      await fake.waitFor('sendMessage', 1);
      await nap(80);
      const photos = callsOf(fake, 'sendPhoto');
      assert.equal(photos.length, 2);
      assert.equal(photos[0].params.caption, captionOf('name-taken', 'Kaelwen'), 'the reason, then a fresh name');
      assert.equal(photos[1].params.caption, captionOf('name-invalid', 'Brunhild'));
      assert.deepEqual(photos.map(drawn), ['PNG:Kaelwen', 'PNG:Brunhild']);
      assert.deepEqual(photos[0].params.reply_markup, stepKeyboard('Kaelwen'));
      assert.equal(callsOf(fake, 'editMessageMedia').length, 1, 'only the first step (the create tap) was an edit');
      // the old steps lose their buttons, in order: the animation message (600), then the first photo (700)
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [600, 700, 701]);
      assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => c.params.text), ['done-1 <b>Free_One</b>']);
    });
    assert.deepEqual(bodies(game, 'create-hero').map((b) => b.name), ['Taken_One', 'bad name!', 'Free_One']);
  });
});

test('a name button that the server says is taken (a lost race): nameLost and a fresh proposal on the SAME message, edited in place; the wait goes on', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    let first = true;
    game.setCreateHeroAnswer((body) => { if (first) { first = false; return sampleCreateHero.nameTaken; } return createdAs(body); });
    game.setNameOptionsAnswer({ ok: true, names: ['Kaelwen', 'Thorgrim', 'Brunhild'] });
    await withBot({ game, updates: [nameTap(40, 'Maksim', { kind: 'photo', messageId: 700, shown: 'Maksim' }), typed(41, 'Free_One')] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      await fake.waitFor('editMessageReplyMarkup', 1);
      const edit = callsOf(fake, 'editMessageMedia');
      assert.equal(edit.length, 1);
      assert.equal(edit[0].params.message_id, 700, 'in place');
      assert.equal(edit[0].params.media.caption, captionOf('name-lost', 'Kaelwen'));
      assert.equal(callsOf(fake, 'sendPhoto').length, 0);
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [700], 'only at the end, when the hero is made');
      assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => c.params.text), ['done-1 <b>Free_One</b>']);
    });
  });
});

test('an editMessageMedia that Telegram refuses is not the end: a new photo message carries the step and the tapped message loses its buttons', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    const logs = await withBot({ game, setup: (fake) => fake.failWith('editMessageMedia', { code: 400, description: 'Bad Request: message can\'t be edited' }), updates: [createTap(20, { kind: 'animation', messageId: 600 })] }, async ({ fake }) => {
      await fake.waitFor('sendPhoto', 1);
      await fake.waitFor('editMessageReplyMarkup', 1);
      assert.equal(callsOf(fake, 'editMessageMedia').length, 1, 'tried once');
      assert.equal(callsOf(fake, 'sendPhoto')[0].params.caption, captionOf('name-prompt', 'Maksim'));
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [600], 'the welcome message loses its stale buttons');
      assert.equal(callsOf(fake, 'sendMessage').length, 0, 'still a picture, not text');
    });
    assert.ok(logs.some((l) => /^editMessageMedia refused \(editMessageMedia: 400 Bad Request: message can't be edited\)/.test(l)), logs.join(' | '));
  });
});

test('a step that is a new message becomes the one the next taps and the wait refer to', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.setCreateHeroAnswer(createdAs);
    // the nudge is tapped (new photo message 700), then a typed name makes the hero: the buttons of 700 come off (the step), and the nudge's own came off at the tap
    await withBot({ game, updates: [createTap(20, { kind: 'text', messageId: 500 }), typed(21, 'Bobby_The')] }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 2);
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [500, 700]);
    });
  });
});

test('a create tap while a step is on screen elsewhere: the new step takes the old step\'s buttons off, the edited message never loses its own new keyboard', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    // 1st tap: a nudge, a new photo 700; 2nd tap: the welcome animation (600) becomes the step, so 700 must lose its buttons; 3rd: random on 600 edits 600 in place: no removal of 600
    await withBot({ game, updates: [createTap(20, { kind: 'text', messageId: 500 }), createTap(21, { kind: 'animation', messageId: 600 }), callbackQuery(22, 'random', { from: PERSON, kind: 'photo', messageId: 600, shown: 'Maksim' })] }, async ({ fake }) => {
      await fake.waitFor('editMessageMedia', 2);
      await nap(80);
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [500, 700]);
    });
  });
});

test('a picture that cannot be made or sent falls back to the text prompt of before (three names as buttons), with a log line, and the flow still works', { timeout: 30000 }, async () => {
  const scenarios = {
    'the renderer fails': { picture: fakePicture({ fail: 'font missing' }), line: /^name picture not made: font missing$/ },
    'sendPhoto is refused': { setup: (fake) => fake.failWith('sendPhoto', { code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' }), line: /^namePrompt picture not sent: sendPhoto: 400 /, tapKind: 'text' },
    'the buttons have no labels': { engagement: { data: { ...data, messages: { ...data.messages, buttons: { create: 'Create', enter: 'Enter' } } }, namePictures: { ru: fakePicture(), en: fakePicture() }, sendGapMs: 10 }, line: /^namePrompt picture not made \(messages\.json has no label for the buttons useName and random\)$/ },
    'the name has a space (a keyboard cannot carry it)': { setNames: ['Mak sim', 'Maksimor', 'Thorgrim'], line: /^namePrompt picture not made \(the name cannot be read back from a tap\)$/ },
  };
  for (const [name, s] of Object.entries(scenarios)) {
    await withGame({}, async (game) => {
      if (s.setNames) game.setNameOptionsAnswer({ ok: true, names: s.setNames });
      game.setCreateHeroAnswer(createdAs);
      const logs = await withBot({ game, picture: s.picture ?? fakePicture(), engagement: s.engagement, setup: s.setup, updates: [createTap(20, { kind: s.tapKind ?? 'animation', messageId: 600 }), typed(21, 'Bobby_The')] }, async ({ fake }) => {
        await fake.waitFor('sendMessage', s.setNames ? 1 : 2);
        await nap(60);
        const messages = callsOf(fake, 'sendMessage');
        if (!s.setNames) {
          assert.equal(messages[0].params.text, 'name-prompt', name);
          assert.deepEqual(messages[0].params.reply_markup, textRows(NAMES), `${name}: today's three name buttons`);
          assert.equal(messages[1].params.text, 'done-1 <b>Bobby_The</b>', `${name}: the typed name still makes the hero`);
        } else assert.equal(messages[0].params.text, 'failed', `${name}: names a keyboard cannot carry end in createFail, as before`);
      });
      assert.ok(logs.some((l) => s.line.test(l)), `${name}: ${logs.join(' | ')}`);
    });
  }
});

test('without a renderer (none could be loaded) the name step is the text prompt of before', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    await withBot({ game, engagement: { data, sendGapMs: 10 }, updates: [createTap(20, { kind: 'animation', messageId: 600 })] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      assert.deepEqual(callsOf(fake, 'sendMessage')[0].params.reply_markup, textRows(NAMES));
      assert.equal(callsOf(fake, 'editMessageMedia').length + callsOf(fake, 'sendPhoto').length, 0);
    });
  });
});

test('create / random for a player who already has a hero: createExists with the Enter button, the tapped message loses its buttons, no picture', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.setNameOptionsAnswer(sampleNameOptions.existing);
    await withBot({ game, updates: [callbackQuery(20, 'random', { from: PERSON, kind: 'photo', messageId: 700, shown: 'Maksim' })] }, async ({ fake, picture }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => c.params.text), [`exists-1 <b>${sampleNameOptions.existing.heroName}</b>`]);
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [700]);
      assert.deepEqual(picture.rendered, []);
    });
  });
});

test('a random tap that the server refuses or cannot answer ends in createFail and the picture loses its buttons', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.setNameOptionsAnswer(sampleNameOptions.refused);
    await withBot({ game, updates: [callbackQuery(20, 'random', { from: PERSON, kind: 'photo', messageId: 700, shown: 'Maksim' })] }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => c.params.text), ['failed']);
      assert.deepEqual(callsOf(fake, 'editMessageReplyMarkup').map((c) => c.params.message_id), [700]);
    });
  });
});

test('random and create taps do nothing without the engagement (no secret), but are answered', { timeout: 20000 }, async () => {
  await withBot({ game: undefined, updates: [callbackQuery(20, 'random', { from: PERSON, kind: 'photo', messageId: 700 }), createTap(21, { kind: 'animation', messageId: 600 })] }, async ({ fake }) => {
    await fake.waitFor('answerCallbackQuery', 2);
    await nap(60);
    for (const method of ['sendMessage', 'sendPhoto', 'editMessageMedia', 'editMessageReplyMarkup']) assert.equal(callsOf(fake, method).length, 0, method);
  });
});

// ---- no mute button -------------------------------------------------------------------------------------------------------------------------

test('a due message whose list says mute is sent without that button; an old mute tap, an unmute tap and /notify still work', { timeout: 20000 }, async () => {
  await withGame({}, async (game) => {
    game.queueDue([{ id: 31, telegramId: 91, kind: 'nudge', variant: 0, slots: {}, group: 'texts', buttons: ['create', 'enter', 'mute'] }]);
    await withBot({ game, updates: [callbackQuery(50, 'mute'), callbackQuery(51, 'unmute'), privateMessage(52, '/notify', 'private', PERSON)] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 4);
      await game.waitFor('/internal/bot/sent', 1);
      const nudge = callsOf(fake, 'sendMessage').find((c) => c.params.chat_id === 91);
      assert.deepEqual(nudge.params.reply_markup.inline_keyboard, [[{ text: 'Create', callback_data: 'create' }], [{ text: 'Enter', web_app: { url: ENTER_URL } }]]);
      assert.deepEqual(callsOf(fake, 'sendMessage').filter((c) => c.params.chat_id === 77).map((c) => c.params.text).sort(), ['muted-1', 'unmuted-1', 'unmuted-1']);
    });
    assert.deepEqual(bodies(game, 'mute'), [{ telegramId: 77, muted: true }, { telegramId: 77, muted: false }, { telegramId: 77, muted: false }]);
    assert.deepEqual(bodies(game, 'sent'), [{ id: 31, ok: true }], 'reported as sent: the message went');
  });
});

// ---- the pieces underneath ------------------------------------------------------------------------------------------------------------------

test('the real renderer through the bot: the uploaded photo is the PNG the renderer makes for the first proposed name, in the size of its template', { timeout: 20000 }, async () => {
  const picture = (await loadNamePictures({ dir: join(here, 'fixtures', 'name-window') })).en;
  await withGame({}, async (game) => {
    await withBot({ game, picture, updates: [createTap(20, { kind: 'animation', messageId: 600 })] }, async ({ fake }) => {
      await fake.waitFor('editMessageMedia', 1);
      const png = callsOf(fake, 'editMessageMedia')[0].files.photo.data;
      assert.ok(png.equals(await picture.render('Maksim')), 'the bytes the renderer makes for Maksim, unchanged by the upload');
      assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [picture.width, picture.height]);
    });
  });
});

test('an upload is multipart with the fields as they are: a caption keeps its empty line, an object is its JSON, a file has its name and type; without files the call stays JSON', async () => {
  const fake = await startFakeTelegram();
  try {
    const api = createApi({ token: fake.token, base: fake.base });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 13, 10, 13, 10, 7]); // bytes that look like line breaks must survive too
    const markup = { inline_keyboard: [[{ text: 'a', callback_data: 'b' }]] };
    await api.call('sendPhoto', { chat_id: 77, caption: 'one\n\n<b>two</b> и', parse_mode: 'HTML', reply_markup: markup, skipped: undefined, nothing: null }, { files: { photo: { data: png, filename: 'x.png', type: 'image/png' } } });
    const [call] = callsOf(fake, 'sendPhoto');
    assert.deepEqual(call.params, { chat_id: 77, caption: 'one\n\n<b>two</b> и', parse_mode: 'HTML', reply_markup: markup });
    assert.deepEqual(Object.keys(call.files), ['photo']);
    assert.equal(call.files.photo.filename, 'x.png');
    assert.equal(call.files.photo.type, 'image/png');
    assert.ok(call.files.photo.data.equals(png));
    await api.call('sendMessage', { chat_id: 77, text: 'plain' });
    await api.call('sendMessage', { chat_id: 77, text: 'plain' }, { files: {} });
    assert.equal(callsOf(fake, 'sendMessage').length, 2);
    assert.equal(callsOf(fake, 'sendMessage')[1].files, undefined, 'an empty file list is a JSON call');
    // a refusal carries the code and the description, never the token
    fake.failWith('sendPhoto', { code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' }, 1);
    await assert.rejects(api.call('sendPhoto', { chat_id: 77 }, { files: { photo: { data: png, filename: 'x.png' } } }), (e) => e.code === 400 && /PHOTO_INVALID_DIMENSIONS/.test(e.message) && !e.message.includes(fake.token));
    await assert.rejects(createApi({ token: fake.token, base: 'http://127.0.0.1:1' }).call('sendPhoto', { chat_id: 77 }, { files: { photo: { data: png, filename: 'x.png' } } }), (e) => e.code === 0 && !e.message.includes(fake.token));
  } finally { await fake.close(); }
});

// ---- languages: the picture, the caption and the labels of one message are in one language ------------------------------------------------------
// The person's language is `from.language_code` (ru and ru-* Russian, anything else English: language.mjs). The test data above is the RUSSIAN data (its labels and texts are
// plain words); `dataEn` and `translationsEn` below are English overlays whose texts all start with "EN", and the two fake renderers write "RU:" or "EN:" before the name.

const dataEn = {
  ...data,
  translations: {
    en: {
      namePrompt: { slots: [], texts: ['EN-name-prompt'] },
      nameTaken: { slots: [], texts: ['EN-name-taken'] },
      nameInvalid: { slots: [], texts: ['EN-name-invalid'] },
      nameLost: { slots: [], texts: ['EN-name-lost'] },
      createFail: { slots: [], texts: ['EN-failed'] },
      createDone: { slots: ['hero'], texts: ['EN-done-0 <b>{hero}</b>', 'EN-done-1 <b>{hero}</b>'] },
      createExists: { slots: ['hero'], texts: ['EN-exists-0 <b>{hero}</b>', 'EN-exists-1 <b>{hero}</b>'] },
      buttons: { create: 'EN Create', enter: 'EN Enter', useName: 'EN Use', random: 'EN Random' },
    },
  },
};
const translationsEn = { en: { welcome: '<b>EN Hi</b>', welcomePlayOnly: '<b>EN play only</b>', playButton: 'EN Go' } };
const packRu = { ...texts, welcomePlayOnly: '<b>RU play only</b>' };
const personOf = (code, over = {}) => ({ id: 77, username: 'alice', first_name: 'Maksim', ...(code === undefined ? {} : { language_code: code }), ...over });
const fromStart = (code, id = 10) => privateMessage(id, '/start', 'private', personOf(code));
/** [language_code, the language the bot must use]: the client's rule. */
const SPEAKERS = [['ru', 'ru'], ['ru-RU', 'ru'], ['en', 'en'], ['en-GB', 'en'], ['de', 'en'], ['pt-BR', 'en'], ['', 'en'], [undefined, 'en']];
const ruLabels = [{ text: 'Go', web_app: { url: URL_ } }];
const enLabels = [{ text: 'EN Go', web_app: { url: URL_ } }];
const enStepKeyboard = (name) => ({ inline_keyboard: [[{ text: 'EN Use', callback_data: `name:${name}` }], [{ text: 'EN Random', callback_data: 'random' }]] });
const fakePictures = () => ({ en: fakePicture({ prefix: 'EN' }), ru: fakePicture({ prefix: 'RU' }) });
const animationOf = (fake) => { const call = callsOf(fake, 'sendAnimation')[0]; return { file: call.files?.animation?.filename, bytes: call.files?.animation?.data, caption: call.params.caption, keyboard: call.params.reply_markup.inline_keyboard }; };

test('/start in each language: ru and ru-* get the Russian animation, caption and labels; en, de, pt-BR, an empty and a missing language_code get the English ones, with the create button', { timeout: 60000 }, async () => {
  await withGame({}, async (game) => {
    game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true });
    for (const [code, lang] of SPEAKERS) {
      await withBot({ game, pack: packRu, translations: translationsEn, dataset: dataEn, updates: [fromStart(code)] }, async ({ fake }) => {
        await fake.waitFor('sendAnimation', 1);
        const sent = animationOf(fake);
        if (lang === 'ru') assert.deepEqual([sent.file, sent.bytes.equals(GIF_RU), sent.caption, sent.keyboard], ['start.ru.gif', true, packRu.welcome, [ruLabels, [{ text: 'Create', callback_data: 'create' }]]], `${code}`);
        else assert.deepEqual([sent.file, sent.bytes.equals(GIF), sent.caption, sent.keyboard], ['start.en.gif', true, translationsEn.en.welcome, [enLabels, [{ text: 'EN Create', callback_data: 'create' }]]], `${code}`);
        assert.equal(callsOf(fake, 'sendMessage').length, 0, `${code}: one message`);
      });
    }
  });
});

test('/start without the create button: the Play-only caption of each language (welcomePlayOnly), with that language\'s Play label', { timeout: 60000 }, async () => {
  for (const [code, lang] of SPEAKERS) {
    await withBot({ game: undefined, pack: packRu, translations: translationsEn, dataset: dataEn, updates: [fromStart(code)] }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      const sent = animationOf(fake);
      assert.deepEqual([sent.file, sent.caption, sent.keyboard], lang === 'ru' ? ['start.ru.gif', packRu.welcomePlayOnly, [ruLabels]] : ['start.en.gif', translationsEn.en.welcomePlayOnly, [enLabels]], `${code}`);
    });
  }
});

test('/start: a key missing in English falls back key by key (a label to the Russian one), but a caption is never Russian under the English animation', { timeout: 60000 }, async () => {
  const start = (code) => [fromStart(code)];
  const canCreate = async (body) => withGame({}, async (game) => { game.setStartedAnswer({ reachable: true, firstStart: true, canCreate: true }); await body(game); });
  // no English playButton: the English caption and animation, the Russian label on the Play button
  await withBot({ game: undefined, pack: packRu, translations: { en: { welcome: translationsEn.en.welcome, welcomePlayOnly: translationsEn.en.welcomePlayOnly } }, dataset: dataEn, updates: start('en') }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 1);
    assert.deepEqual([animationOf(fake).file, animationOf(fake).caption, animationOf(fake).keyboard], ['start.en.gif', translationsEn.en.welcomePlayOnly, [ruLabels]]);
  });
  // no English welcomePlayOnly: the English welcome (the same language) is used, not the Russian play-only text
  await withBot({ game: undefined, pack: packRu, translations: { en: { welcome: translationsEn.en.welcome, playButton: 'EN Go' } }, dataset: dataEn, updates: start('en') }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 1);
    assert.deepEqual([animationOf(fake).file, animationOf(fake).caption, animationOf(fake).keyboard], ['start.en.gif', translationsEn.en.welcome, [enLabels]]);
  });
  // no English welcome and the create button on: the caption would be Russian, so the whole message goes Russian (its animation too)
  await canCreate(async (game) => {
    await withBot({ game, pack: packRu, translations: { en: { welcomePlayOnly: translationsEn.en.welcomePlayOnly, playButton: 'EN Go' } }, dataset: dataEn, updates: start('en') }, async ({ fake }) => {
      await fake.waitFor('sendAnimation', 1);
      assert.deepEqual([animationOf(fake).file, animationOf(fake).caption, animationOf(fake).keyboard], ['start.ru.gif', packRu.welcome, [ruLabels, [{ text: 'Create', callback_data: 'create' }]]]);
    });
  });
  // no English texts at all (no file): an English person gets the Russian message, picture and caption together
  await withBot({ game: undefined, pack: packRu, translations: {}, dataset: dataEn, updates: start('de') }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 1);
    assert.deepEqual([animationOf(fake).file, animationOf(fake).caption, animationOf(fake).keyboard], ['start.ru.gif', packRu.welcomePlayOnly, [ruLabels]]);
  });
  // a missing Russian animation: a Russian person gets the English animation WITH the English caption
  await withBot({ game: undefined, pack: packRu, translations: translationsEn, dataset: dataEn, startGifs: { en: GIF_PATH }, updates: start('ru') }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 1);
    assert.deepEqual([animationOf(fake).file, animationOf(fake).caption, animationOf(fake).keyboard], ['start.en.gif', translationsEn.en.welcomePlayOnly, [enLabels]]);
  });
  // a missing English animation: an English person gets the Russian pair
  await withBot({ game: undefined, pack: packRu, translations: translationsEn, dataset: dataEn, startGifs: { ru: GIF_PATH_RU }, updates: start('en') }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 1);
    assert.deepEqual([animationOf(fake).file, animationOf(fake).caption, animationOf(fake).keyboard], ['start.ru.gif', packRu.welcomePlayOnly, [ruLabels]]);
  });
  // a Russian person, no Russian animation and no English caption: no picture is possible, so a text message in Russian
  await withBot({ game: undefined, pack: packRu, translations: {}, dataset: dataEn, startGifs: { en: GIF_PATH }, updates: start('ru') }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 1);
    assert.equal(callsOf(fake, 'sendAnimation').length, 0);
    assert.deepEqual([callsOf(fake, 'sendMessage')[0].params.text, callsOf(fake, 'sendMessage')[0].params.reply_markup.inline_keyboard], [packRu.welcomePlayOnly, [ruLabels]]);
  });
  // no animation at all: the text message in the person's own language
  await withBot({ game: undefined, pack: packRu, translations: translationsEn, dataset: dataEn, startGifs: {}, updates: [...start('en'), fromStart('ru', 11)] }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 2);
    assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => [c.params.text, c.params.reply_markup.inline_keyboard]), [[translationsEn.en.welcomePlayOnly, [enLabels]], [packRu.welcomePlayOnly, [ruLabels]]]);
  });
});

test('/start: a Telegram refusal of the animation sends the text message in the same language, and the file_id of each file is kept apart (the English and the Russian animation are two files)', { timeout: 40000 }, async () => {
  await withBot({ game: undefined, pack: packRu, translations: translationsEn, dataset: dataEn, setup: (fake) => fake.failWith('sendAnimation', { code: 400, description: 'Bad Request: wrong file type' }, 1), updates: [fromStart('en')] }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 1);
    const message = callsOf(fake, 'sendMessage')[0].params;
    assert.deepEqual([message.text, message.reply_markup.inline_keyboard], [translationsEn.en.welcomePlayOnly, [enLabels]], 'the English text, not the Russian one');
  });
  // Russian, English, Russian, English: each file is uploaded once, then sent by its own id
  await withBot({ game: undefined, pack: packRu, translations: translationsEn, dataset: dataEn, updates: [fromStart('ru', 10), fromStart('en', 11), fromStart('ru', 12), fromStart('en-US', 13)] }, async ({ fake }) => {
    await fake.waitFor('sendAnimation', 4);
    const [ru1, en1, ru2, en2] = callsOf(fake, 'sendAnimation');
    assert.deepEqual([ru1.files?.animation.filename, en1.files?.animation.filename, ru2.files, en2.files], ['start.ru.gif', 'start.en.gif', undefined, undefined], 'two uploads, then two sends by id');
    assert.match(ru2.params.animation, /^ANIMATION-\d+$/);
    assert.match(en2.params.animation, /^ANIMATION-\d+$/);
    assert.notEqual(ru2.params.animation, en2.params.animation, 'one id per file');
    assert.deepEqual([ru2.params.caption, en2.params.caption], [packRu.welcomePlayOnly, translationsEn.en.welcomePlayOnly], 'by id, but still the caption of the language');
  });
});

test('/play and /help are not localized: an English person gets the Russian text and the Russian Play label', { timeout: 30000 }, async () => {
  await withBot({ game: undefined, pack: packRu, translations: translationsEn, dataset: dataEn, updates: [privateMessage(10, '/play', 'private', personOf('en')), privateMessage(11, '/help', 'private', personOf('de'))] }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 2);
    assert.deepEqual(callsOf(fake, 'sendMessage').map((c) => [c.params.text, c.params.reply_markup.inline_keyboard]), [['Open it', [ruLabels]], [texts.help, [ruLabels]]]);
    assert.equal(callsOf(fake, 'sendAnimation').length, 0);
  });
});

test('the name step in each language: the SAME message becomes the photo of that language\'s window, with the caption and the two labels of that language', { timeout: 60000 }, async () => {
  await withGame({}, async (game) => {
    for (const [code, lang] of SPEAKERS) {
      const pictures = fakePictures();
      await withBot({ game, pictures, dataset: dataEn, updates: [createTap(20, { from: personOf(code), kind: 'animation', messageId: 600 })] }, async ({ fake }) => {
        await fake.waitFor('editMessageMedia', 1);
        const edit = callsOf(fake, 'editMessageMedia')[0];
        assert.equal(drawn(edit), lang === 'ru' ? 'RU:Maksim' : 'EN:Maksim', `${code}: the window of the language`);
        assert.equal(edit.params.media.caption, lang === 'ru' ? captionOf('name-prompt', 'Maksim') : captionOf('EN-name-prompt', 'Maksim'), `${code}: the caption of the language`);
        assert.deepEqual(edit.params.reply_markup, lang === 'ru' ? stepKeyboard('Maksim') : enStepKeyboard('Maksim'), `${code}: the labels of the language`);
        assert.deepEqual([pictures.ru.rendered, pictures.en.rendered], lang === 'ru' ? [['Maksim'], []] : [[], ['Maksim']], 'only the one window was drawn');
      });
    }
  });
});

test('an English person from a nudge or a random tap: a NEW English photo for the nudge (text message), the same message edited again for random, both in English', { timeout: 30000 }, async () => {
  await withGame({}, async (game) => {
    game.setNameOptionsAnswer({ ok: true, names: ['Thorgrim', 'Maksim', 'Kaelwen'] });
    await withBot({ game, pictures: fakePictures(), dataset: dataEn, updates: [createTap(20, { from: personOf('en'), kind: 'text', messageId: 500 }), callbackQuery(21, 'random', { from: personOf('en'), kind: 'photo', messageId: 700, shown: 'Thorgrim' })] }, async ({ fake }) => {
      await fake.waitFor('sendPhoto', 1);
      await fake.waitFor('editMessageMedia', 1);
      const photo = callsOf(fake, 'sendPhoto')[0];
      assert.deepEqual([drawn(photo), photo.params.caption, photo.params.reply_markup], ['EN:Thorgrim', captionOf('EN-name-prompt', 'Thorgrim'), enStepKeyboard('Thorgrim')]);
      const edit = callsOf(fake, 'editMessageMedia')[0];
      assert.deepEqual([drawn(edit), edit.params.media.caption, edit.params.reply_markup], ['EN:Maksim', captionOf('EN-name-prompt', 'Maksim'), enStepKeyboard('Maksim')], 'random: not the shown Thorgrim');
    });
  });
});

test('the answers that end the flow are in the language of the person: createDone with the Enter button, createExists, createFail; the taken, invalid and lost reasons come with a window of that language', { timeout: 60000 }, async () => {
  await withGame({}, async (game) => {
    // created: the English confirmation and the English Enter label; Russian stays Russian
    game.setCreateHeroAnswer(createdAs);
    for (const [code, expected, label] of [['en', 'EN-done-1 <b>Maksimor</b>', 'EN Enter'], ['ru', 'done-1 <b>Maksimor</b>', 'Enter']]) {
      await withBot({ game, pictures: fakePictures(), dataset: dataEn, updates: [nameTap(40, 'Maksimor', { from: personOf(code), kind: 'photo', messageId: 700, shown: 'Maksimor' })] }, async ({ fake }) => {
        await fake.waitFor('editMessageReplyMarkup', 1);
        await nap(50);
        const sent = callsOf(fake, 'sendMessage')[0].params;
        assert.deepEqual([sent.text, sent.reply_markup], [expected, { inline_keyboard: [[{ text: label, web_app: { url: ENTER_URL } }]] }], code);
      });
    }
    // a hero exists already
    game.setNameOptionsAnswer({ ok: true, created: false, heroName: 'Thorgrim' });
    await withBot({ game, pictures: fakePictures(), dataset: dataEn, updates: [createTap(41, { from: personOf('de'), kind: 'animation', messageId: 600 })] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      const sent = callsOf(fake, 'sendMessage')[0].params;
      assert.deepEqual([sent.text, sent.reply_markup.inline_keyboard[0][0].text], ['EN-exists-1 <b>Thorgrim</b>', 'EN Enter']);
    });
    // a refusal of the server: createFail
    game.setNameOptionsAnswer({ ok: false, reason: 'disabled' });
    for (const [code, expected] of [['en', 'EN-failed'], ['ru', 'failed']]) {
      await withBot({ game, pictures: fakePictures(), dataset: dataEn, updates: [createTap(42, { from: personOf(code), kind: 'animation', messageId: 600 })] }, async ({ fake }) => {
        await fake.waitFor('sendMessage', 1);
        assert.equal(callsOf(fake, 'sendMessage')[0].params.text, expected, code);
      });
    }
  });
  // taken / invalid after a typed name, lost after a button: the reason and a fresh window, in the language
  const reasons = [['name_taken', 'typed', 'name-taken'], ['name_invalid', 'typed', 'name-invalid'], ['name_taken', 'button', 'name-lost']];
  for (const [code, lang] of [['en', 'en'], ['ru', 'ru']]) {
    for (const [reason, via, key] of reasons) {
      await withGame({}, async (game) => {
        game.setCreateHeroAnswer({ ok: false, reason });
        game.setNameOptionsAnswer({ ok: true, names: ['Kaelwen', 'Thorgrim', 'Brunhild'] });
        const updates = via === 'typed' ? [createTap(50, { from: personOf(code), kind: 'animation', messageId: 600 }), privateMessage(51, 'Bobby_The', 'private', personOf(code))] : [nameTap(50, 'Bobby_The', { from: personOf(code), kind: 'photo', messageId: 700, shown: 'Bobby_The' })];
        await withBot({ game, pictures: fakePictures(), dataset: dataEn, updates }, async ({ fake }) => {
          await fake.waitFor(via === 'typed' ? 'sendPhoto' : 'editMessageMedia', 1);
          const call = callsOf(fake, via === 'typed' ? 'sendPhoto' : 'editMessageMedia')[0];
          const caption = via === 'typed' ? call.params.caption : call.params.media.caption;
          assert.deepEqual([drawn(call), caption], lang === 'en' ? ['EN:Kaelwen', captionOf(`EN-${key}`, 'Kaelwen')] : ['RU:Kaelwen', captionOf(key, 'Kaelwen')], `${code} ${reason} ${via}`);
          assert.deepEqual(call.params.reply_markup ?? call.params.reply_markup, lang === 'en' ? enStepKeyboard('Kaelwen') : stepKeyboard('Kaelwen'));
        });
      });
    }
  }
});

test('the name step when a picture or a caption of the person\'s language is missing: the other language\'s picture goes with ITS caption and labels, never mixed; no picture at all is the text prompt in the person\'s language', { timeout: 60000 }, async () => {
  const tap = (code) => [createTap(20, { from: personOf(code), kind: 'animation', messageId: 600 })];
  await withGame({}, async (game) => {
    // no Russian window: a Russian person gets the English window with the English caption and labels
    const enOnly = { en: fakePicture({ prefix: 'EN' }) };
    await withBot({ game, pictures: enOnly, dataset: dataEn, updates: tap('ru') }, async ({ fake }) => {
      await fake.waitFor('editMessageMedia', 1);
      const edit = callsOf(fake, 'editMessageMedia')[0];
      assert.deepEqual([drawn(edit), edit.params.media.caption, edit.params.reply_markup], ['EN:Maksim', captionOf('EN-name-prompt', 'Maksim'), enStepKeyboard('Maksim')]);
    });
    // no English window: an English person gets the Russian window with the Russian caption and labels
    await withBot({ game, pictures: { ru: fakePicture({ prefix: 'RU' }) }, dataset: dataEn, updates: tap('en') }, async ({ fake }) => {
      await fake.waitFor('editMessageMedia', 1);
      const edit = callsOf(fake, 'editMessageMedia')[0];
      assert.deepEqual([drawn(edit), edit.params.media.caption, edit.params.reply_markup], ['RU:Maksim', captionOf('name-prompt', 'Maksim'), stepKeyboard('Maksim')]);
    });
    // the English caption of this kind is missing: the window goes Russian too (the Russian caption and labels), instead of an English window under a Russian caption
    const noPrompt = { ...dataEn, translations: { en: { ...dataEn.translations.en, namePrompt: undefined } } };
    await withBot({ game, pictures: fakePictures(), dataset: noPrompt, updates: tap('en') }, async ({ fake }) => {
      await fake.waitFor('editMessageMedia', 1);
      const edit = callsOf(fake, 'editMessageMedia')[0];
      assert.deepEqual([drawn(edit), edit.params.media.caption, edit.params.reply_markup], ['RU:Maksim', captionOf('name-prompt', 'Maksim'), stepKeyboard('Maksim')]);
    });
    // a missing English LABEL falls back to the Russian label alone, under the English window and caption
    const noRandom = { ...dataEn, translations: { en: { ...dataEn.translations.en, buttons: { create: 'EN Create', useName: 'EN Use' } } } };
    await withBot({ game, pictures: fakePictures(), dataset: noRandom, updates: tap('en') }, async ({ fake }) => {
      await fake.waitFor('editMessageMedia', 1);
      const edit = callsOf(fake, 'editMessageMedia')[0];
      assert.deepEqual([drawn(edit), edit.params.media.caption, edit.params.reply_markup], ['EN:Maksim', captionOf('EN-name-prompt', 'Maksim'), { inline_keyboard: [[{ text: 'EN Use', callback_data: 'name:Maksim' }], [{ text: 'Random', callback_data: 'random' }]] }]);
    });
    // no window at all: the text prompt (three names as buttons) in the person's own language, key by key
    for (const [code, text] of [['en', 'EN-name-prompt'], ['ru', 'name-prompt']]) {
      await withBot({ game, pictures: {}, dataset: dataEn, updates: tap(code) }, async ({ fake }) => {
        await fake.waitFor('sendMessage', 1);
        assert.equal(callsOf(fake, 'sendPhoto').length + callsOf(fake, 'editMessageMedia').length, 0, 'no picture');
        assert.equal(callsOf(fake, 'sendMessage')[0].params.text, text, code);
        assert.deepEqual(callsOf(fake, 'sendMessage')[0].params.reply_markup, textRows(NAMES), code);
      });
    }
  });
});

test('a nudge (a due message) stays Russian, labels included, whatever the overlay says; the English person who taps its create button gets the English step', { timeout: 40000 }, async () => {
  await withGame({}, async (game) => {
    game.queueDue([{ id: 1, telegramId: 77, kind: 'nudge', variant: 0, slots: {}, buttons: ['create', 'enter'] }]);
    await withBot({ game, pictures: fakePictures(), dataset: dataEn, updates: [] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      const nudge = callsOf(fake, 'sendMessage')[0].params;
      assert.deepEqual([nudge.text, nudge.reply_markup.inline_keyboard.map((row) => row[0].text)], ['nudge-0', ['Create', 'Enter']], 'the Russian nudge and its Russian labels');
      fake.push(createTap(20, { from: personOf('en'), kind: 'text', messageId: 500 }));
      await fake.waitFor('sendPhoto', 1);
      assert.equal(callsOf(fake, 'sendPhoto')[0].params.caption, captionOf('EN-name-prompt', 'Maksim'));
    });
  });
});
