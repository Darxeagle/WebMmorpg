// The nudge of the bot engagement build (DECISIONS D10): rendering a due message, the taps, /notify, the poll loop and the send queue, against a fake
// Telegram and a stub game server. The texts of most tests are synthetic, so they do not break when the Game Designer rewrites messages.json; some tests
// run the real data folder through the renderer. The server's JSON bodies are the committed fixtures (test/fixtures), not hand-typed copies.
// Nothing here reaches a real Telegram or a real game server.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { loadEngagement, runBot } from '../bot.mjs';
import { DEFAULT_ENGAGEMENT_DATA_DIR, engagementDataDir, repoRoot } from '../config.mjs';
import {
  actionFor, backoffSeconds, buildKeyboard, clampPollSeconds, createEngagement, enterUrl, escapeHtml, NAME_WAIT_MS, POLL_MAX_SECONDS, POLL_MIN_SECONDS, renderMessage, renderNameChoice,
  renderReply, renderText, DUE_LIMIT, SEND_GAP_MS,
} from '../engagement.mjs';
import { DEFAULT_DATA_DIR, EXTRA_GROUPS, KINDS, loadEngagementData, NAME_KINDS, SLOT_SAMPLES } from '../engagementData.mjs';
import { createServerApi, ServerApiError } from '../serverApi.mjs';
import { createApi, TelegramError } from '../telegram.mjs';
import { callbackQuery, myChatMember, privateMessage, startFakeTelegram } from './fakeTelegram.mjs';
import { sampleCreateHero, sampleDue, sampleNameOptions, startStubGameServer } from './stubGameServer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const URL_ = 'https://example.test/play/';
const ENTER_URL = 'https://example.test/play/?enter=1';
const texts = {
  name: 'Name', shortDescription: 'short', description: 'long', welcome: '<b>Hi</b>', playButton: 'Go', help: '<i>help</i>',
  commands: [{ command: 'start', description: 'S' }, { command: 'play', description: 'Open it' }, { command: 'help', description: 'H' }, { command: 'notify', description: 'N' }],
  menuButtonText: 'Go', miniApp: { title: 't', description: 'd', shortName: 'play' }, pitch: 'p',
};
/** Synthetic engagement data: person 77 gets variant 77 % n of every kind (nudge-2, but the due messages below say variant 4: nudge-1). */
const data = {
  messages: {
    nudge: { slots: [], texts: ['nudge-0', 'nudge-1', 'nudge-2'] },
    story: { slots: ['hero', 'kills'], texts: ['<b>{hero}</b> won {kills}', 'second {hero}'], liveTexts: ['live-0 {hero}', 'live-1 {hero}', 'live-2 {hero}'], idleTexts: ['idle-0 {hero}'] },
    createDone: { slots: ['hero'], texts: ['done-0 <b>{hero}</b>', 'done-1 <b>{hero}</b>'] },
    createExists: { slots: ['hero'], texts: ['exists-0 <b>{hero}</b>', 'exists-1 <b>{hero}</b>'] },
    createFail: { slots: [], texts: ['failed'] },
    muteDone: { slots: [], texts: ['muted-0', 'muted-1'] },
    unmuteDone: { slots: [], texts: ['unmuted-0', 'unmuted-1'] },
    namePrompt: { slots: [], texts: ['name-prompt'] },
    nameTaken: { slots: [], texts: ['name-taken'] },
    nameInvalid: { slots: [], texts: ['name-invalid'] },
    nameLost: { slots: [], texts: ['name-lost'] },
    buttons: { create: 'Create', enter: 'Enter', useName: 'Use this', random: 'Random', allow: 'Allow', openBot: 'Open' }, // no mute label: the button is gone
  },
  rules: {},
  names: {},
};
/** A due message: the nudge of the committed fixture (so a renamed key breaks these tests too) for person 77 with variant 4. */
const due = (over = {}) => ({ ...sampleDue.messages[0], id: 11, telegramId: 77, variant: 4, ...over });
const HERO = sampleCreateHero.created.heroName;
const FAST = [5, 5, 5];
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

const until = async (cond, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for a condition');
    await nap(10);
  }
};

/**
 * Runs the service (fake Telegram + the given stub game server) until `body` is done, then stops it; returns the log lines.
 * `setup(fake)` runs before the service starts; `engagement` is runBot's option (the synthetic data and a short pause between sends by default).
 */
async function withBot({ game, updates = [], engagement = { data, sendGapMs: 10 }, setup, retryDelaysMs = FAST }, body) {
  const fake = await startFakeTelegram();
  const ac = new AbortController();
  const logs = [];
  try {
    setup?.(fake);
    for (const u of updates) fake.push(u);
    const serverApi = game && createServerApi({ baseUrl: game.base, secret: game.secret });
    const done = runBot({ api: createApi({ token: fake.token, base: fake.base }), texts, url: URL_, log: (l) => logs.push(l), signal: ac.signal, pollSeconds: 1, serverApi, retryDelaysMs, engagement });
    await body({ fake, logs });
    ac.abort();
    await done;
    const all = logs.join('\n');
    assert.ok(!all.includes(fake.token), 'the token is never logged');
    if (game) assert.ok(!all.includes(game.secret), 'the secret is never logged');
    return logs;
  } finally { ac.abort(); await fake.close(); }
}

const sentCalls = (fake) => fake.calls.filter((c) => c.method === 'sendMessage');
const sentReports = (game) => game.on('/internal/bot/sent').map((r) => r.body);

// ---- the pure parts -------------------------------------------------------------------------------------------------------------------------

test('renderMessage: the text variant is texts[variant % n], and the buttons are a callback and a web_app to the Mini App with ?enter=1; the `mute` the fixture lists is skipped', () => {
  const r = renderMessage(due({ variant: 4 }), { data, url: URL_ });
  assert.deepEqual(r, {
    ok: true,
    params: {
      chat_id: 77,
      text: 'nudge-1',
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[{ text: 'Create', callback_data: 'create' }], [{ text: 'Enter', web_app: { url: ENTER_URL } }]] },
    },
  });
  assert.deepEqual(due().buttons, ['create', 'enter', 'mute'], 'the fixture still lists mute (a server that predates its removal, a message in flight)');
  assert.equal(renderMessage(due({ variant: 3 }), { data, url: URL_ }).params.text, 'nudge-0');
  assert.equal(renderMessage(due({ variant: 12345678901 }), { data, url: URL_ }).params.text, 'nudge-' + (12345678901 % 3));
  assert.equal(renderMessage(due({ variant: undefined, telegramId: 80 }), { data, url: URL_ }).params.text, 'nudge-' + (80 % 3), 'no variant: the person id rotates');
  assert.equal(renderMessage(due({ buttons: [] }), { data, url: URL_ }).params.reply_markup, undefined, 'no buttons, no keyboard');
  assert.equal(enterUrl('https://x.test/p?a=1'), 'https://x.test/p?a=1&enter=1');
  assert.equal(enterUrl(URL_), ENTER_URL);
});

test('renderMessage: slots are filled and HTML-escaped; a text with a slot the server did not fill, or an unknown one, is refused', () => {
  const story = (slots, kind = 'story', variant = 0) => renderMessage(due({ kind, variant, slots, buttons: [] }), { data, url: URL_ });
  assert.equal(story({ hero: '<i>A&B</i>', kills: 12 }).params.text, '<b>&lt;i&gt;A&amp;B&lt;/i&gt;</b> won 12');
  assert.equal(story({ hero: 'Tom', kills: 0 }).params.text, '<b>Tom</b> won 0', 'zero is a value');
  assert.equal(story({ hero: 'Tom', kills: 3, extra: 'ignored' }).params.text, '<b>Tom</b> won 3');
  for (const slots of [{ hero: 'Tom' }, {}, undefined, null, [], { hero: 'Tom', kills: '' }, { hero: 'Tom', kills: null }, { hero: 'Tom', kills: NaN }, { hero: 'Tom', kills: { n: 1 } }, { hero: 'Tom', kills: true }]) {
    const r = story(slots);
    assert.equal(r.ok, false, JSON.stringify(slots));
    assert.match(r.reason, /^no value for slot \{kills\}|^no value for slot \{hero\}, no value for slot \{kills\}/);
  }
  const odd = { ...data, messages: { ...data.messages, nudge: { slots: [], texts: ['hello {nope} and {constructor}'] } } };
  const unknown = renderMessage(due({ slots: { nope: 'x', constructor: 'y' } }), { data: odd, url: URL_ });
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /unknown slot \{nope\}/);
});

test('renderMessage: an unknown kind, an unknown button, a button without a label, a bad id or a too long text is refused, never sent half-right', () => {
  const ok = (over) => renderMessage(due(over), { data, url: URL_ });
  assert.match(ok({ kind: 'levelUp' }).reason, /no texts for kind "levelUp"/);
  assert.match(ok({ kind: 'buttons' }).reason, /no texts for kind "buttons"/);
  assert.match(ok({ kind: 5 }).reason, /bad kind/);
  assert.match(ok({ buttons: ['create', 'allow'] }).reason, /unknown button "allow"/, 'allow / openBot are canvas buttons, not for the bot');
  assert.match(ok({ buttons: ['wat'] }).reason, /unknown button "wat"/);
  assert.match(ok({ buttons: 'create' }).reason, /buttons is not a list/);
  assert.match(ok({ telegramId: 0 }).reason, /bad telegramId/);
  assert.match(ok({ telegramId: '77' }).reason, /bad telegramId/);
  assert.equal(renderMessage(null, { data, url: URL_ }).ok, false);
  const noLabel = { ...data, messages: { ...data.messages, buttons: { ...data.messages.buttons, create: '' } } };
  assert.match(renderMessage(due(), { data: noLabel, url: URL_ }).reason, /unknown button "create"/);
  const huge = { ...data, messages: { ...data.messages, nudge: { slots: [], texts: ['x'.repeat(4097)] } } };
  assert.match(renderMessage(due(), { data: huge, url: URL_ }).reason, /4097 characters/);
  assert.match(renderMessage(due(), { data, url: 'not a url' }).reason, /not a valid url/);
  assert.equal(buildKeyboard(['create'], { data: null, url: URL_ }).ok, false);
  assert.equal(renderText({ data: null, kind: 'nudge', variant: 0, slots: {} }).ok, false);
});

test('renderMessage: the due `group` picks the text list (D11); none, an unknown one or a kind without it means texts; the variant is taken modulo the chosen list', () => {
  const story = (over) => renderMessage(due({ kind: 'story', slots: { hero: 'Tom', kills: 5 }, buttons: ['enter', 'mute'], ...over }), { data, url: URL_ });
  assert.equal(story({ group: 'texts', variant: 5 }).params.text, 'second Tom', '5 % 2');
  assert.equal(story({ group: 'liveTexts', variant: 4 }).params.text, 'live-1 Tom', '4 % 3');
  assert.equal(story({ group: 'liveTexts', variant: 3 }).params.text, 'live-0 Tom');
  assert.equal(story({ group: 'idleTexts', variant: 4 }).params.text, 'idle-0 Tom', 'a list of one');
  for (const group of [undefined, null, '', 'bogus', 'liveText', 'slots', 'constructor', '__proto__', 7, ['liveTexts']]) {
    assert.equal(story({ group, variant: 0 }).params.text, '<b>Tom</b> won 5', `group ${JSON.stringify(group)} is texts`);
  }
  const noGroup = story({ variant: 0 });
  assert.equal(noGroup.params.text, '<b>Tom</b> won 5');
  assert.equal(renderText({ data, kind: 'story', variant: 1, slots: { hero: 'Tom' }, group: 'liveTexts' }).text, 'live-1 Tom', 'renderText takes the group too');
  assert.equal(renderMessage(due({ group: 'liveTexts', variant: 4 }), { data, url: URL_ }).params.text, 'nudge-1', 'the nudge has no liveTexts: texts');
  assert.equal(renderMessage(due({ group: 'idleTexts', variant: 4 }), { data, url: URL_ }).params.text, 'nudge-1');

  // A group that is there but empty or broken is refused; the slot rules hold in every group.
  const withGroup = (list) => ({ ...data, messages: { ...data.messages, story: { slots: ['hero'], texts: ['plain {hero}'], liveTexts: list } } });
  const live = (list, slots = { hero: 'Tom' }) => renderMessage(due({ kind: 'story', group: 'liveTexts', variant: 0, slots }), { data: withGroup(list), url: URL_ });
  assert.match(live([]).reason, /^no texts for kind "story" \(group liveTexts\)$/);
  assert.match(live('live').reason, /^no texts for kind "story" \(group liveTexts\)$/);
  assert.match(live([5]).reason, /text 0 of kind "story" is not a string/);
  assert.match(live(['hi {nope}']).reason, /unknown slot \{nope\}/);
  assert.match(live(['hi {hero}'], {}).reason, /no value for slot \{hero\}/);
  assert.equal(live(['hi {hero}']).params.text, 'hi Tom');
  assert.equal(renderMessage(due({ kind: 'story', group: 'texts', variant: 0, slots: { hero: 'Tom' } }), { data: withGroup([]), url: URL_ }).params.text, 'plain Tom', 'texts is still there');
});

test('renderReply: the confirmation of a tap carries the hero name and the Enter button; the others carry no keyboard', () => {
  const done = renderReply({ data, url: URL_, kind: 'createDone', chatId: 77, telegramId: 77, slots: { hero: 'Berengar' }, enter: true });
  assert.deepEqual(done.params, {
    chat_id: 77,
    text: 'done-1 <b>Berengar</b>',
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: 'Enter', web_app: { url: ENTER_URL } }]] },
  });
  assert.equal(renderReply({ data, url: URL_, kind: 'muteDone', chatId: 77, telegramId: 78 }).params.text, 'muted-0');
  assert.equal(renderReply({ data, url: URL_, kind: 'createFail', chatId: 77, telegramId: 78 }).params.reply_markup, undefined);
  assert.equal(renderReply({ data, url: URL_, kind: 'createDone', chatId: 77, telegramId: 77, slots: {}, enter: true }).ok, false, 'the hero slot must have a value');
  assert.equal(escapeHtml('<&>"'), '&lt;&amp;&gt;"');
});

test('actionFor: callback taps (create / mute / unmute / name:<Name>), a private typed text and a private /notify; everything else is nothing, and a foreign callback still carries its id', () => {
  const ctx = { botUsername: 'b' };
  assert.deepEqual(actionFor(callbackQuery(1, 'create'), ctx), { type: 'tap', queryId: 'q1', action: 'create', telegramId: 77, username: 'alice', firstName: null, language: 'en', chatId: 77, messageId: 500, media: false, shownName: null });
  assert.equal(actionFor(callbackQuery(1, 'create', { from: { id: 77, username: 'alice', first_name: 'Maksim' } }), ctx).firstName, 'Maksim', 'every tap carries the first name');
  assert.equal(actionFor(callbackQuery(1, 'create', { from: { id: 77, first_name: '' } }), ctx).firstName, null, 'an empty first name is none');
  assert.equal(actionFor(callbackQuery(2, 'mute'), ctx).action, 'mute');
  assert.equal(actionFor(callbackQuery(3, 'unmute'), ctx).action, 'unmute');
  for (const foreign of [callbackQuery(4, 'delete everything'), callbackQuery(5, 'create', { chatType: 'supergroup', chatId: -100 }), callbackQuery(6, 'create', { from: { id: 9, is_bot: true } }), callbackQuery(7, undefined)]) {
    const a = actionFor(foreign, ctx);
    assert.equal(a.type, 'tap');
    assert.equal(a.action, null, JSON.stringify(foreign));
    assert.ok(a.queryId, 'a button must always be answered');
  }
  assert.deepEqual(actionFor({ update_id: 8, callback_query: { id: 'x', from: { id: 5 }, data: 'create' } }, ctx), { type: 'tap', queryId: 'x', action: 'create', telegramId: 5, username: null, firstName: null, language: 'en', chatId: 5, messageId: null, media: false, shownName: null }, 'no message: the private chat is the person');
  assert.equal(actionFor({ update_id: 9, callback_query: { from: { id: 5 }, data: 'create' } }, ctx), null, 'no query id: nothing to answer');

  // A name button: `name:` + 1..48 non-space characters, read structurally (the name rule is the server's), and the name is exactly what the button has.
  const person = { id: 77, username: 'alice', first_name: 'Maksim' };
  assert.deepEqual(actionFor(callbackQuery(20, 'name:Maksimor', { from: person, messageId: 501 }), ctx), {
    type: 'tap', queryId: 'q20', action: 'name', name: 'Maksimor', telegramId: 77, username: 'alice', firstName: 'Maksim', language: 'en', chatId: 77, messageId: 501, media: false, shownName: null,
  });
  for (const name of ['a', 'x'.repeat(48), 'Thor_the-Bold!', 'Ivanич', 'name:again']) assert.equal(actionFor(callbackQuery(21, `name:${name}`), ctx).name, name, `name:${name} is read as it is`);
  assert.equal(actionFor(callbackQuery(22, 'create'), ctx).name, undefined, 'only a name tap carries a name');
  for (const bad of ['name:', 'name', 'name :Bob', 'Name:Bob', 'names:Bob', ' name:Bob', 'name:Bob ', 'name:Bob\n', 'name:a b', `name:${'x'.repeat(49)}`, 'name: x', 'create name:Bob']) {
    const a = actionFor(callbackQuery(23, bad), ctx);
    assert.equal(a.action, null, `${JSON.stringify(bad)} is not a name button`);
    assert.equal(a.name, undefined);
    assert.ok(a.queryId, 'and it is still answered');
  }
  for (const foreign of [callbackQuery(24, 'name:Bob', { chatType: 'supergroup', chatId: -100 }), callbackQuery(25, 'name:Bob', { from: { id: 9, is_bot: true } })]) assert.equal(actionFor(foreign, ctx).action, null, JSON.stringify(foreign));

  // A private command message is ONE kind of action, whatever the command: the engagement ends the wait for a name in one place and unmutes only for /notify.
  assert.deepEqual(actionFor(privateMessage(10, '/notify', 'private', { id: 77, username: 'alice' }), ctx), { type: 'command', command: 'notify', telegramId: 77, username: 'alice', chatId: 77 });
  assert.deepEqual(actionFor(privateMessage(11, '/Notify@B now'), ctx), { type: 'command', command: 'notify', telegramId: 77, username: null, chatId: 77 });
  assert.deepEqual(actionFor(privateMessage(15, '/start'), ctx), { type: 'command', command: 'start', telegramId: 77, username: null, chatId: 77 });
  for (const command of ['help', 'play', 'whatever']) assert.equal(actionFor(privateMessage(16, `/${command} now`), ctx).command, command, command);

  // A typed text: a private plain text message of a person that is not a command. The caller decides whether the chat is waiting for a name.
  assert.deepEqual(actionFor(privateMessage(30, '  Bobby ', 'private', person), ctx), { type: 'typed', text: '  Bobby ', telegramId: 77, firstName: 'Maksim', username: 'alice', language: 'en', chatId: 77 }, 'the text is as it came');
  assert.deepEqual(actionFor(privateMessage(31, 'notify', 'private', { id: 78 }), ctx), { type: 'typed', text: 'notify', telegramId: 78, firstName: null, username: null, language: 'en', chatId: 77 }, 'a word is not a command');
  // the language of a tap and of a typed text is the person's `language_code` (the rule of the client: ru and ru-* are Russian, everything else English)
  for (const [code, lang] of [['ru', 'ru'], ['ru-RU', 'ru'], ['de', 'en'], ['en-GB', 'en'], [undefined, 'en'], ['', 'en']]) {
    const from = { id: 77, ...(code === undefined ? {} : { language_code: code }) };
    assert.equal(actionFor(callbackQuery(60, 'create', { from }), ctx).language, lang, `tap ${code}`);
    assert.equal(actionFor(privateMessage(61, 'Bobby', 'private', from), ctx).language, lang, `typed ${code}`);
  }
  assert.equal(actionFor(privateMessage(32, 'Ivanич the Great'), ctx).text, 'Ivanич the Great', 'whatever the person typed: the name rule is the server\'s');
  for (const none of [
    privateMessage(12, '/notify@other_bot'), privateMessage(13, '/notify', 'supergroup'), privateMessage(14, '/notify', 'private', { id: 5, is_bot: true }), privateMessage(55, '/start', 'private', { id: 0 }), myChatMember(17, 'kicked'), { update_id: 18 },
    privateMessage(40, 'Bobby', 'supergroup'), privateMessage(41, 'Bobby', 'channel'), privateMessage(42, 'Bobby', 'private', { id: 5, is_bot: true }), privateMessage(43, 'Bobby', 'private', { id: 0 }), privateMessage(44, 'Bobby', 'private', {}),
    privateMessage(45, ''), privateMessage(46, '   \n\t'), privateMessage(49, ' /start'), privateMessage(50, '/ spaced'), privateMessage(51, '/start@other_bot'), privateMessage(52, '//'),
    { update_id: 53, message: { message_id: 53, chat: { id: 77, type: 'private' }, from: { id: 77 }, photo: [{ file_id: 'x' }] } },
    { update_id: 54, message: { message_id: 54, chat: { id: 77, type: 'private' }, from: { id: 77 }, text: 5 } },
  ]) {
    assert.equal(actionFor(none, ctx), null, JSON.stringify(none));
  }
});

test('the poll interval is clamped to 15..600 s, a bad one counts as 60 s, and failures back off 15, 30, 60 ... up to 600 s', () => {
  assert.deepEqual([POLL_MIN_SECONDS, POLL_MAX_SECONDS], [15, 600]);
  assert.deepEqual([0, 1, 14, 15, 15.2, 60, 599, 600, 601, 99999].map(clampPollSeconds), [15, 15, 15, 15, 16, 60, 599, 600, 600, 600]);
  for (const bad of [undefined, null, '60', NaN, Infinity, {}]) assert.equal(clampPollSeconds(bad), 60, String(bad));
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 50, 5000].map(backoffSeconds), [15, 30, 60, 120, 240, 480, 600, 600, 600, 600]);
  assert.ok(SEND_GAP_MS >= 1100, 'at least 1.1 s between two sends');
});

test('the real messages.json renders for every kind, text group and variant with the slot registry, and the real data folder passes the loader', () => {
  const real = loadEngagement({ log: (l) => assert.fail(`the committed data folder must load: ${l}`) });
  assert.ok(real);
  for (const kind of KINDS) {
    for (const group of ['texts', ...(EXTRA_GROUPS[kind] ?? [])]) {
      if (real.messages[kind][group] === undefined) continue; // an optional group the designer did not write: the bot falls back to texts
      for (let variant = 0; variant < real.messages[kind][group].length; variant++) {
        const r = renderText({ data: real, kind, variant, slots: SLOT_SAMPLES, group });
        assert.ok(r.ok, `${kind}.${group}[${variant}]: ${r.reason}`);
        assert.ok(!/[{}]/.test(r.text), `${kind}.${group}[${variant}] has a placeholder left`);
      }
    }
  }
  assert.deepEqual(renderText({ data: real, kind: 'killed', variant: 1, slots: SLOT_SAMPLES, group: 'liveTexts' }), renderText({ data: real, kind: 'killed', variant: 1, slots: SLOT_SAMPLES }), 'killed has no liveTexts: texts');
  const nudge = renderMessage({ id: 1, telegramId: 123456789, kind: 'nudge', variant: 123456789, slots: {}, buttons: ['create', 'enter', 'mute'] }, { data: real, url: URL_ });
  assert.ok(nudge.ok, nudge.reason);
  assert.deepEqual(nudge.params.reply_markup.inline_keyboard.map(([b]) => b.callback_data ?? 'web_app'), ['create', 'web_app'], 'the mute button is not drawn, whatever the list says');
  assert.equal(nudge.params.reply_markup.inline_keyboard[0][0].text, real.messages.buttons.create);
});

/** A text of the real data with its slots filled from `slots`, written out here on purpose (not the renderer under test); the values need no escaping. */
const filled = (template, slots) => template.replace(/\{(\w+)\}/g, (_, name) => String(slots[name]));

test('every message of due.sample.json renders through the REAL data folder as the server sends it: story from liveTexts, levelUp with its skill list, found with its three slots, event buttons without create', () => {
  const real = loadEngagement({ log: (l) => assert.fail(`the committed data folder must load: ${l}`) });
  const [dueNudge, dueStory, dueLevelUp, dueFound] = sampleDue.messages;
  assert.deepEqual([dueNudge.kind, dueStory.kind, dueStory.group, dueLevelUp.kind, dueFound.kind], ['nudge', 'story', 'liveTexts', 'levelUp', 'found'], 'the fixture is the four messages this test reads');
  assert.equal(sampleDue.messages.length, 4);
  const [nudge, story, levelUp, found] = sampleDue.messages.map((m) => renderMessage(m, { data: real, url: URL_ }));
  for (const [m, r] of [[dueNudge, nudge], [dueStory, story], [dueLevelUp, levelUp], [dueFound, found]]) {
    assert.ok(r.ok, `${m.kind}: ${r.reason}`);
    assert.ok(!/[{}]/.test(r.params.text), `${m.kind}: a placeholder is left`);
    assert.equal(r.params.parse_mode, 'HTML');
    assert.equal(r.params.chat_id, m.telegramId);
    assert.deepEqual(r.params.link_preview_options, { is_disabled: true });
  }

  const live = real.messages.story.liveTexts;
  assert.equal(story.params.text, filled(live[dueStory.variant % live.length], dueStory.slots));
  assert.ok(!real.messages.story.texts.some((t) => filled(t, dueStory.slots) === story.params.text), 'not a text of the default group');
  const levelTexts = real.messages.levelUp.texts;
  assert.equal(levelUp.params.text, filled(levelTexts[dueLevelUp.variant % levelTexts.length], dueLevelUp.slots));
  assert.ok(levelUp.params.text.includes('Whirlwind Slash, Rallying Cry') || !levelTexts[dueLevelUp.variant % levelTexts.length].includes('{skill}'), 'the skill list reaches the text');

  // found (the stop reason of the auto-hero build): its three slots fill, in both variants, and the hero name, level and kills reach the text
  const foundTexts = real.messages.found.texts;
  assert.equal(found.params.text, filled(foundTexts[dueFound.variant % foundTexts.length], dueFound.slots));
  for (const [variant, template] of foundTexts.entries()) {
    const r = renderMessage({ ...dueFound, variant }, { data: real, url: URL_ });
    assert.ok(r.ok, r.reason);
    for (const value of [dueFound.slots.hero, dueFound.slots.level, dueFound.slots.kills]) assert.ok(r.params.text.includes(String(value)), `found variant ${variant} shows ${value}`);
    assert.equal(r.params.text, filled(template, dueFound.slots));
  }

  const buttons = (r) => r.params.reply_markup.inline_keyboard.map(([b]) => b.callback_data ?? 'web_app');
  assert.deepEqual(buttons(nudge), ['create', 'web_app'], 'the fixture lists mute: it is skipped');
  for (const event of [story, levelUp, found]) {
    assert.deepEqual(buttons(event), ['web_app'], 'an event message has no create button and no mute button');
    assert.deepEqual(event.params.reply_markup.inline_keyboard.map(([b]) => b.text), [real.messages.buttons.enter]);
    assert.equal(event.params.reply_markup.inline_keyboard[0][0].web_app.url, ENTER_URL);
  }
});

test('the whole service sends the fixture batch (nudge, story, levelUp, found) with the real data and reports each as sent', { timeout: 20000 }, async () => {
  const real = loadEngagement({ log: (l) => assert.fail(`the committed data folder must load: ${l}`) });
  const game = await startStubGameServer();
  game.queueDue(sampleDue.messages, sampleDue.pollAfterSeconds);
  try {
    await withBot({ game, engagement: { data: real, sendGapMs: 10 } }, async ({ fake }) => {
      await fake.waitFor('sendMessage', sampleDue.messages.length);
      await game.waitFor('/internal/bot/sent', sampleDue.messages.length);
      const calls = sentCalls(fake);
      assert.deepEqual(calls.map((c) => c.params.chat_id), sampleDue.messages.map((m) => m.telegramId));
      for (const [i, c] of calls.entries()) {
        const m = sampleDue.messages[i];
        assert.equal(c.params.parse_mode, 'HTML');
        assert.ok(!/[{}]/.test(c.params.text), `${m.kind}: a placeholder is left in "${c.params.text}"`);
        assert.deepEqual(c.params.reply_markup.inline_keyboard.map(([b]) => b.callback_data ?? 'web_app'), m.buttons.filter((b) => b !== 'mute').map((b) => (b === 'enter' ? 'web_app' : b)), `${m.kind}: the buttons the server listed, without mute`);
      }
      const story = sampleDue.messages[1];
      const live = real.messages.story.liveTexts;
      assert.equal(calls[1].params.text, filled(live[story.variant % live.length], story.slots), 'the story text comes from liveTexts');
      const found = sampleDue.messages[3];
      const foundTexts = real.messages.found.texts;
      assert.equal(calls[3].params.text, filled(foundTexts[found.variant % foundTexts.length], found.slots), 'the found text comes from found.texts');
    });
    assert.deepEqual(sentReports(game), sampleDue.messages.map((m) => ({ id: m.id, ok: true })));
  } finally { await game.close(); }
});

// ---- the data folder ------------------------------------------------------------------------------------------------------------------------

test('an invalid or missing data folder is ONE log line and null; WEBRPG_ENGAGEMENT_DATA picks the folder', () => {
  assert.equal(engagementDataDir({}), DEFAULT_ENGAGEMENT_DATA_DIR);
  assert.equal(engagementDataDir({ WEBRPG_ENGAGEMENT_DATA: '/somewhere' }), '/somewhere');
  const dir = mkdtempSync(join(tmpdir(), 'engagement-data-'));
  try {
    const lines = [];
    const log = (l) => lines.push(l);
    assert.equal(loadEngagement({ dir: join(dir, 'missing'), log }), null);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^engagement data not loaded \(/);

    cpSync(DEFAULT_ENGAGEMENT_DATA_DIR, dir, { recursive: true });
    assert.ok(loadEngagement({ dir, log }), 'a copy of the committed folder is fine');
    assert.equal(lines.length, 1, 'a good folder says nothing');

    const messages = JSON.parse(readFileSync(join(dir, 'messages.json'), 'utf8'));
    messages.nudge.texts = ['{nope} <u>x</u>'];
    writeFileSync(join(dir, 'messages.json'), JSON.stringify(messages));
    assert.equal(loadEngagement({ dir, log }), null);
    assert.equal(lines.length, 2);
    assert.match(lines[1], /^engagement data in .* is not valid \(\d+ error\(s\), the first: /);

    writeFileSync(join(dir, 'rules.json'), '{ broken');
    assert.equal(loadEngagement({ dir, log }), null);
    assert.equal(lines.length, 3);
    assert.match(lines[2], /^engagement data not loaded \(/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the default data folder is named once (config.mjs): the validator command line, the bot and the image copy all use it', () => {
  assert.equal(DEFAULT_DATA_DIR, DEFAULT_ENGAGEMENT_DATA_DIR, 'engagementData.mjs does not carry a second path');
  assert.equal(engagementDataDir({}), DEFAULT_DATA_DIR);
  for (const file of ['messages.json', 'rules.json', 'names.json']) assert.ok(existsSync(join(DEFAULT_ENGAGEMENT_DATA_DIR, file)), `${file} is in the default folder`);

  // The command line without a folder checks (and prints) the same folder.
  const cli = spawnSync(process.execPath, [resolve(here, '..', 'engagementData.mjs'), '--no-location'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.ok(cli.stdout.startsWith(`engagement data: ${DEFAULT_ENGAGEMENT_DATA_DIR}`), cli.stdout.split('\n')[0]);

  // release/Dockerfile.bot copies the three files to the same place under /app, where config.mjs looks (repoRoot = /app in the image).
  const dockerfile = join(repoRoot, 'release', 'Dockerfile.bot');
  if (!existsSync(dockerfile)) return;
  const inRepo = relative(repoRoot, DEFAULT_ENGAGEMENT_DATA_DIR).split(sep).join('/');
  const text = readFileSync(dockerfile, 'utf8');
  for (const file of ['messages.json', 'rules.json', 'names.json']) assert.ok(text.includes(`${inRepo}/${file}`), `Dockerfile.bot copies ${inRepo}/${file}`);
  assert.ok(text.includes(`/app/${inRepo}/`), `Dockerfile.bot puts them under /app/${inRepo}/`);
});

// ---- the service: the nudge -----------------------------------------------------------------------------------------------------------------

test('the bot polls the server for due messages with the secret, sends what is due, and reports it as sent', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due()]);
  try {
    const logs = await withBot({ game }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      await game.waitFor('/internal/bot/sent', 1);
      assert.equal(sentCalls(fake)[0].params.text, 'nudge-1');
    });
    const [poll] = game.on('/internal/bot/due');
    assert.equal(poll.method, 'GET');
    assert.equal(poll.query, `?limit=${DUE_LIMIT}`);
    assert.equal(poll.headers['x-bot-secret'], game.secret);
    assert.deepEqual(sentReports(game), [{ id: 11, ok: true }]);
    assert.ok(logs.some((l) => l === 'due 11 (nudge) -> sendMessage'));
    assert.ok(logs.some((l) => /^sent -> game server/.test(l)));
  } finally { await game.close(); }
});

test('the nudge as Telegram receives it: text, HTML mode, no link preview, the create and enter buttons in order and no mute button although the server listed it', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due({ id: 12, telegramId: 91, variant: 4 })]);
  try {
    await withBot({ game }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      await game.waitFor('/internal/bot/sent', 1);
      assert.deepEqual(sentCalls(fake)[0].params, {
        chat_id: 91,
        text: 'nudge-1',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: 'Create', callback_data: 'create' }], [{ text: 'Enter', web_app: { url: ENTER_URL } }]] },
      });
    });
    assert.deepEqual(sentReports(game), [{ id: 12, ok: true }]);
  } finally { await game.close(); }
});

test('the send queue keeps its pause between two due messages (150 ms here, 1100 ms by default), one after the other', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due({ id: 1, telegramId: 71 }), due({ id: 2, telegramId: 72 }), due({ id: 3, telegramId: 73 })]);
  try {
    await withBot({ game, engagement: { data, sendGapMs: 150 } }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 3);
      await game.waitFor('/internal/bot/sent', 3);
      const at = sentCalls(fake).map((c) => c.at);
      assert.ok(at[1] - at[0] >= 130 && at[2] - at[1] >= 130, `sends at ${at.map((t) => t - at[0])}`);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.chat_id), [71, 72, 73]);
    });
    assert.deepEqual(sentReports(game).map((b) => b.id), [1, 2, 3]);
  } finally { await game.close(); }
});

test('an outage (a 5xx from Telegram) stops the batch: the first message is tried once, the rest are reported failed without a send attempt', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due({ id: 1, telegramId: 71 }), due({ id: 2, telegramId: 72 }), due({ id: 3, telegramId: 73 })]);
  try {
    const logs = await withBot({ game, setup: (fake) => fake.failSendWith({ code: 502, description: 'Bad Gateway' }) }, async ({ fake }) => {
      await game.waitFor('/internal/bot/sent', 3);
      assert.equal(sentCalls(fake).length, 1, 'only the first message was tried');
    });
    assert.deepEqual(sentReports(game), [{ id: 1, ok: false, errorCode: 502 }, { id: 2, ok: false }, { id: 3, ok: false }]);
    assert.ok(logs.some((l) => /Telegram looks unreachable; next poll in \d+ s/.test(l)));
    assert.equal(game.on('/internal/bot/due').length, 1, 'the next poll waits (backoff), it does not hammer');
  } finally { await game.close(); }
});

test('a 429 waits retry_after and tries again; the message is sent once and reported ok', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due()]);
  try {
    await withBot({ game, setup: (fake) => fake.failSendWith({ code: 429, description: 'Too Many Requests: retry after 1', retryAfter: 1 }, 1) }, async ({ fake }) => {
      await game.waitFor('/internal/bot/sent', 1);
      const calls = sentCalls(fake);
      assert.equal(calls.length, 2);
      assert.ok(calls[1].at - calls[0].at >= 900, `waited ${calls[1].at - calls[0].at} ms`);
      assert.deepEqual(calls[1].params, calls[0].params);
    });
    assert.deepEqual(sentReports(game), [{ id: 11, ok: true }]);
  } finally { await game.close(); }
});

test('a 429 that does not go away is given up after 3 tries and reported with errorCode 429', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due()]);
  try {
    await withBot({ game, setup: (fake) => fake.failSendWith({ code: 429, description: 'Too Many Requests: retry after 0', retryAfter: 0 }) }, async ({ fake }) => {
      await game.waitFor('/internal/bot/sent', 1);
      assert.equal(sentCalls(fake).length, 3);
    });
    assert.deepEqual(sentReports(game), [{ id: 11, ok: false, errorCode: 429 }]);
  } finally { await game.close(); }
});

test('a Telegram error is reported with its code (403: the person blocked the bot), not retried, and the next message still goes', { timeout: 20000 }, async () => {
  for (const [code, description] of [[403, 'Forbidden: bot was blocked by the user'], [400, 'Bad Request: chat not found']]) {
    const game = await startStubGameServer();
    game.queueDue([due({ id: 31, telegramId: 71 }), due({ id: 32, telegramId: 72 })]);
    try {
      const logs = await withBot({ game, setup: (fake) => fake.failSendWith({ code, description }) }, async ({ fake }) => {
        await game.waitFor('/internal/bot/sent', 2);
        assert.equal(sentCalls(fake).length, 2, 'one try each: never twice');
      });
      assert.deepEqual(sentReports(game), [{ id: 31, ok: false, errorCode: code }, { id: 32, ok: false, errorCode: code }]);
      assert.ok(logs.some((l) => l === `due 31: send failed (sendMessage: ${code} ${description})`), logs.join('\n'));
    } finally { await game.close(); }
  }
});

test('a message the bot cannot render is refused and reported (no code); the rest of the batch goes on', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([
    due({ id: 21, kind: 'story', variant: 0, slots: { hero: 'Tom' } }), // {kills} has no value
    due({ id: 22, kind: 'story', variant: 0, slots: { hero: 'Tom', kills: 5 }, buttons: [] }),
    due({ id: 23, kind: 'levelUp' }), // no such kind in the data
    due({ id: 24, buttons: ['create', 'wat'] }),
    { id: 25, nonsense: true },
    'garbage',
  ]);
  try {
    const logs = await withBot({ game }, async ({ fake }) => {
      await game.waitFor('/internal/bot/sent', 5);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['<b>Tom</b> won 5']);
    });
    assert.deepEqual(sentReports(game), [{ id: 21, ok: false }, { id: 22, ok: true }, { id: 23, ok: false }, { id: 24, ok: false }, { id: 25, ok: false }]);
    assert.ok(logs.includes('due 21: not sent (no value for slot {kills})'), logs.join('\n'));
    assert.ok(logs.includes('due: a message without a valid id was skipped'));
  } finally { await game.close(); }
});

test('a message whose group list is empty, or whose group text has an unknown slot, is refused and reported failed; a message of the same kind in another group still goes', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  const odd = { ...data, messages: { ...data.messages, story: { slots: ['hero'], texts: ['plain {hero}'], liveTexts: [], idleTexts: ['idle {nope}'] } } };
  const story = (id, group) => due({ id, kind: 'story', variant: 0, group, slots: { hero: 'Tom', nope: 'x' }, buttons: ['enter', 'mute'] });
  game.queueDue([story(41, 'liveTexts'), story(42, 'idleTexts'), story(43, 'texts')]);
  try {
    const logs = await withBot({ game, engagement: { data: odd, sendGapMs: 10 } }, async ({ fake }) => {
      await game.waitFor('/internal/bot/sent', 3);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['plain Tom']);
    });
    assert.deepEqual(sentReports(game), [{ id: 41, ok: false }, { id: 42, ok: false }, { id: 43, ok: true }]);
    assert.ok(logs.includes('due 41: not sent (no texts for kind "story" (group liveTexts))'), logs.join('\n'));
    assert.ok(logs.includes('due 42: not sent (unknown slot {nope})'), logs.join('\n'));
  } finally { await game.close(); }
});

test('the result of a send is reported with the same bounded retry as a Start: a restarting server does not lose it', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due()]);
  game.failNext(503, 2, '/internal/bot/sent');
  try {
    await withBot({ game }, async () => { await game.waitFor('/internal/bot/sent', 3); });
    assert.deepEqual(sentReports(game), [{ id: 11, ok: true }, { id: 11, ok: true }, { id: 11, ok: true }]);
  } finally { await game.close(); }
});

test('due failures back off 15, 30, 60 s and the pause the server asks for is clamped to 15..600 s; the bot keeps answering and logs a repeated failure once', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.failNext(503, 3, '/internal/bot/due');
  game.queueDue([], 5); // asks for 5 s: 15
  game.queueDue([], 9999); // 600
  game.queueDueRaw({ messages: 'oops', pollAfterSeconds: 60 }); // not our API: a failure again, so 15
  const sleeps = [];
  const sleep = (ms) => { sleeps.push(ms); return nap(15); };
  try {
    const logs = await withBot({ game, updates: [privateMessage(10, '/start')], engagement: { data, sleep, sendGapMs: 10 } }, async ({ fake }) => {
      await until(() => sleeps.length >= 7);
      await fake.waitFor('sendMessage', 1); // the command loop was never held up
    });
    assert.deepEqual(sleeps.slice(0, 7), [15000, 30000, 60000, 15000, 600000, 15000, 60000]);
    const failed = logs.filter((l) => l.startsWith('due failed'));
    assert.equal(failed.length, 2, `a failure that repeats is not logged again: ${failed.join(' | ')}`);
    assert.equal(failed[0], 'due failed (1 in a row): due: 503 server_busy; next try in 15 s');
    assert.match(failed[1], /^due failed \(1 in a row\): due: the answer has no message list; next try in 15 s$/);
    assert.ok(logs.includes('due: the game server answers again'));
  } finally { await game.close(); }
});

test('a game server that rejects the secret (401) only slows the due polling down; nothing is sent, nothing crashes', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  const sleeps = [];
  const sleep = (ms) => { sleeps.push(ms); return nap(15); };
  try {
    const serverApi = createServerApi({ baseUrl: game.base, secret: 'wrong-secret-9876543210-9876543210-xx' });
    const fake = await startFakeTelegram();
    const ac = new AbortController();
    const logs = [];
    try {
      fake.push(privateMessage(10, '/help'));
      const done = runBot({ api: createApi({ token: fake.token, base: fake.base }), texts, url: URL_, log: (l) => logs.push(l), signal: ac.signal, pollSeconds: 1, serverApi, retryDelaysMs: FAST, engagement: { data, sleep } });
      await until(() => sleeps.length >= 3);
      await fake.waitFor('sendMessage', 1);
      ac.abort();
      await done;
    } finally { ac.abort(); await fake.close(); }
    assert.deepEqual(sleeps.slice(0, 3), [15000, 30000, 60000]);
    assert.ok(logs.some((l) => l === 'due failed (1 in a row): due: 401 unauthorized; next try in 15 s'));
  } finally { await game.close(); }
});

test('an invalid data folder: no due polling and no tap handling, but /start still answers and is still reported', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due()]);
  try {
    const logs = await withBot({
      game,
      engagement: { data: null },
      updates: [callbackQuery(50, 'create'), privateMessage(51, '/start'), privateMessage(52, '/notify')],
    }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      await game.waitFor('/internal/bot/started', 2);
      await fake.waitFor('getUpdates', 2);
      assert.equal(sentCalls(fake)[0].params.text, texts.welcome);
      assert.equal(sentCalls(fake).length, 1, '/notify has no text without the data: no reply');
      assert.deepEqual(fake.calls.find((c) => c.method === 'answerCallbackQuery').params, { callback_query_id: 'q50' }, 'a button never spins');
    });
    assert.deepEqual(game.requests.map((r) => r.path), ['/internal/bot/started', '/internal/bot/started'], 'no due, no create-hero, no mute');
    assert.ok(!logs.some((l) => /engagement on/.test(l)));
  } finally { await game.close(); }
});

test('without a game server secret the engagement is off too, and the bot answers as before', { timeout: 20000 }, async () => {
  await withBot({ game: undefined, updates: [privateMessage(10, '/help'), callbackQuery(11, 'mute')] }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 1);
    await fake.waitFor('answerCallbackQuery', 1);
    await fake.waitFor('getUpdates', 2);
    assert.equal(sentCalls(fake).length, 1);
  });
});

// ---- the service: taps and /notify ----------------------------------------------------------------------------------------------------------

const PERSON = { id: 77, username: 'alice', first_name: 'Maksim' };
const NAMES = sampleNameOptions.options.names;
const nameRows = (names) => names.map((n) => [{ text: n, callback_data: `name:${n}` }]);
const namePrompt = (text, names = NAMES) => ({ chat_id: 77, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: nameRows(names) } });
const ENTER_ONLY = { inline_keyboard: [[{ text: 'Enter', web_app: { url: ENTER_URL } }]] };
/** What the stub answers to create-hero with a name: the hero is made with exactly that name. */
const createdAs = (body) => ({ ok: true, created: true, heroName: body.name });

test('a create tap: answered first, then the name-options call, then the prompt with the server\'s three names as buttons; the nudge keeps its buttons; the loop is not held up meanwhile', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  let release;
  const gate = new Promise((r) => { release = r; });
  game.setNameOptionsAnswer(async () => { await gate; return sampleNameOptions.options; });
  try {
    await withBot({ game, updates: [callbackQuery(20, 'create', { from: PERSON })] }, async ({ fake }) => {
      await game.waitFor('/internal/bot/name-options', 1);
      assert.deepEqual(fake.calls.find((c) => c.method === 'answerCallbackQuery').params, { callback_query_id: 'q20' }, 'answered before the server call finished');
      assert.equal(sentCalls(fake).length, 0, 'no reply yet');
      fake.push(privateMessage(21, '/help', 'private', { id: 78 })); // somebody else is served while the names are being found
      await fake.waitFor('sendMessage', 1);
      assert.equal(sentCalls(fake)[0].params.text, texts.help);
      release();
      await fake.waitFor('sendMessage', 2);
      await fake.waitFor('getUpdates', 2);
      await nap(80);

      const order = fake.calls.map((c) => c.method).filter((m) => ['answerCallbackQuery', 'sendMessage', 'editMessageReplyMarkup'].includes(m));
      assert.deepEqual(order, ['answerCallbackQuery', 'sendMessage', 'sendMessage'], 'no edit: the tapped nudge keeps its buttons and there is no older prompt');
      assert.deepEqual(sentCalls(fake)[1].params, namePrompt('name-prompt'), 'exactly the fixture\'s three names: label = name, callback_data = name:<Name>, one per row');
    });
    assert.deepEqual(game.on('/internal/bot/name-options').map((r) => r.body), [{ telegramId: 77, firstName: 'Maksim', username: 'alice' }]);
    assert.equal(game.on('/internal/bot/create-hero').length, 0, 'no hero yet: the player has not chosen');
  } finally { await game.close(); }
});

test('a tapped name creates the hero with exactly that name: createDone with the Enter button, the prompt loses its buttons, no create-hero call without a name', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.setCreateHeroAnswer(createdAs);
  try {
    await withBot({ game, updates: [callbackQuery(20, 'create', { from: PERSON }), callbackQuery(21, 'name:Maksimor', { from: PERSON, messageId: 1 })] }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      await nap(80);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['name-prompt', 'done-1 <b>Maksimor</b>']);
      assert.deepEqual(sentCalls(fake)[1].params.reply_markup, ENTER_ONLY);
      assert.deepEqual(fake.calls.filter((c) => c.method === 'editMessageReplyMarkup').map((c) => c.params), [{ chat_id: 77, message_id: 1, reply_markup: { inline_keyboard: [] } }], 'the tapped prompt (the fake Telegram numbers every message 1)');
      assert.deepEqual(fake.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => c.params.callback_query_id), ['q20', 'q21']);
    });
    assert.deepEqual(game.on('/internal/bot/create-hero').map((r) => r.body), [{ telegramId: 77, username: 'alice', name: 'Maksimor' }]);
  } finally { await game.close(); }
});

test('a name typed after the tap creates the hero (trimmed, otherwise as typed); the tap and the text of one person are served in the order they came; the prompt loses its buttons', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.setCreateHeroAnswer(createdAs);
  try {
    await withBot({ game, updates: [callbackQuery(20, 'create', { from: PERSON }), privateMessage(21, '  Bobby_The  ', 'private', PERSON)] }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      await nap(80);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['name-prompt', 'done-1 <b>Bobby_The</b>']);
      assert.deepEqual(sentCalls(fake)[1].params.reply_markup, ENTER_ONLY);
      assert.deepEqual(fake.calls.filter((c) => c.method === 'editMessageReplyMarkup').map((c) => c.params.message_id), [1]);
    });
    assert.deepEqual(game.on('/internal/bot/create-hero').map((r) => r.body), [{ telegramId: 77, username: 'alice', name: 'Bobby_The' }]);
    assert.deepEqual(game.requests.map((r) => r.path).filter((p) => p !== '/internal/bot/due'), ['/internal/bot/name-options', '/internal/bot/create-hero'], 'names first, then the hero');
  } finally { await game.close(); }
});

test('a second create tap is harmless: the taps of one person are served one after the other, both answered, no crash, a failing edit is ignored', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  let release;
  const gate = new Promise((r) => { release = r; });
  let n = 0;
  game.setNameOptionsAnswer(async () => { n++; if (n === 1) await gate; return n === 1 ? sampleNameOptions.options : sampleNameOptions.existing; });
  try {
    const logs = await withBot({
      game,
      updates: [callbackQuery(20, 'create', { queryId: 'first' }), callbackQuery(21, 'create', { queryId: 'second' })],
      setup: (fake) => fake.failWith('editMessageReplyMarkup', { code: 400, description: 'Bad Request: message is not modified' }),
    }, async ({ fake }) => {
      await game.waitFor('/internal/bot/name-options', 1);
      await fake.waitFor('answerCallbackQuery', 2);
      await nap(80);
      assert.equal(game.on('/internal/bot/name-options').length, 1, 'the second call waits for the first: the person is served in order');
      release();
      await fake.waitFor('sendMessage', 2);
      await fake.waitFor('editMessageReplyMarkup', 2);
      await fake.waitFor('getUpdates', 2);
      assert.deepEqual(fake.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => c.params.callback_query_id), ['first', 'second']);
      assert.equal(game.on('/internal/bot/name-options').length, 2);
      assert.equal(game.on('/internal/bot/create-hero').length, 0, 'asking for names makes no hero');
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['name-prompt', `exists-1 <b>${HERO}</b>`], 'the second answer (created:false) is the "you already have this hero" text');
    });
    assert.ok(!logs.some((l) => /failed/.test(l)), logs.join('\n'));
  } finally { await game.close(); }
});

test('a create tap that cannot get three usable names ends in createFail; the tapped message loses its buttons and no wait starts', { timeout: 20000 }, async () => {
  const long = 'x'.repeat(60);
  const answer = (body, line) => [(game) => game.setNameOptionsAnswer(body), line];
  const scenarios = {
    'name_failed': answer({ ...sampleNameOptions.refused, reason: 'name_failed' }, /^name-options refused \(name_failed\)$/),
    'disabled': answer(sampleNameOptions.refused, /^name-options refused \(disabled\)$/),
    'a weird reason is not repeated': answer({ ...sampleNameOptions.refused, reason: 'x'.repeat(300) }, /^name-options refused \(unexpected answer\)$/),
    'ok without names': answer({ ok: true }, /^name-options refused \(unexpected answer\)$/),
    'names is not a list': answer({ ok: true, names: 'Maksim' }, /^name-options refused \(unexpected answer\)$/),
    'created:false without a hero name': answer({ ok: true, created: false }, /^name-options refused \(unexpected answer\)$/),
    'a name over 64 bytes of callback_data': answer({ ok: true, names: ['Maksim', 'Maksimor', long] }, /^namePrompt not sent \(name 3 does not fit 64 bytes of callback_data\)$/),
    'an empty name': answer({ ok: true, names: ['Maksim', '', 'Thorgrim'] }, /^namePrompt not sent \(name 2 is not a non-empty string\)$/),
    'a name that is not a string': answer({ ok: true, names: ['Maksim', 5, 'Thorgrim'] }, /^namePrompt not sent \(name 2 is not a non-empty string\)$/),
    'a name with a space': answer({ ok: true, names: ['Maksim', 'Mak sim', 'Thorgrim'] }, /^namePrompt not sent \(name 2 cannot be read back from a tap\)$/),
    'four names': answer({ ok: true, names: ['A1', 'B2', 'C3', 'D4'] }, /^namePrompt not sent \(names is not a list of 1\.\.3\)$/),
    'no names': answer({ ok: true, names: [] }, /^namePrompt not sent \(names is not a list of 1\.\.3\)$/),
    'the server is restarting': [(game) => game.failNext(503, 1, '/internal/bot/name-options'), /^name-options failed: name-options: 503 server_busy$/],
  };
  for (const [name, [arrange, logLine]] of Object.entries(scenarios)) {
    const game = await startStubGameServer();
    arrange(game);
    try {
      const logs = await withBot({ game, updates: [callbackQuery(20, 'create')] }, async ({ fake }) => {
        await fake.waitFor('editMessageReplyMarkup', 1);
        assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['failed'], name);
        assert.equal(sentCalls(fake)[0].params.reply_markup, undefined);
        assert.deepEqual(fake.calls.filter((c) => c.method === 'editMessageReplyMarkup').map((c) => c.params.message_id), [500], name);
      });
      assert.ok(logs.some((l) => logLine.test(l)), `${name}: ${logs.join(' | ')}`);
      assert.equal(game.on('/internal/bot/create-hero').length, 0, name);
    } finally { await game.close(); }
  }
});

test('a mute tap: answered, the server told, muteDone sent, the buttons come off; a server that cannot be reached leaves the buttons for another try', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    await withBot({ game, updates: [callbackQuery(30, 'mute')] }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['muted-1']);
      assert.equal(sentCalls(fake)[0].params.reply_markup, undefined);
    });
    assert.deepEqual(game.on('/internal/bot/mute').map((r) => r.body), [{ telegramId: 77, muted: true }]);
  } finally { await game.close(); }

  const down = await startStubGameServer();
  down.failNext(503, 1, '/internal/bot/mute');
  try {
    const logs = await withBot({ game: down, updates: [callbackQuery(31, 'mute'), privateMessage(32, '/help')] }, async ({ fake }) => {
      await fake.waitFor('answerCallbackQuery', 1);
      await fake.waitFor('sendMessage', 1); // the /help
      await nap(100);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), [texts.help], 'no text says "failed": nothing is sent');
      assert.equal(fake.calls.filter((c) => c.method === 'editMessageReplyMarkup').length, 0);
    });
    assert.ok(logs.includes('mute failed: mute: 503 server_busy'));
  } finally { await down.close(); }
});

test('/notify unmutes and answers unmuteDone; it is also reported as a Start; an unmute tap does the same; a group is ignored', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    await withBot({ game, updates: [privateMessage(40, '/notify'), privateMessage(41, '/notify', 'supergroup'), callbackQuery(42, 'unmute')] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 2);
      await fake.waitFor('editMessageReplyMarkup', 1);
      await game.waitFor('/internal/bot/started', 1);
      await fake.waitFor('getUpdates', 2);
      assert.deepEqual(sentCalls(fake).map((c) => [c.params.chat_id, c.params.text]), [[77, 'unmuted-1'], [77, 'unmuted-1']]);
    });
    assert.deepEqual(game.on('/internal/bot/mute').map((r) => r.body), [{ telegramId: 77, muted: false }, { telegramId: 77, muted: false }]);
    assert.equal(game.on('/internal/bot/started').length, 1, 'the private /notify is a Start, the group one is nothing');
  } finally { await game.close(); }
});

test('a button of another kind, from a group or from a bot is answered and nothing else happens', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    await withBot({
      game,
      updates: [callbackQuery(60, 'delete everything'), callbackQuery(61, 'create', { chatType: 'supergroup', chatId: -100 }), callbackQuery(62, 'mute', { from: { id: 9, is_bot: true } })],
    }, async ({ fake }) => {
      await fake.waitFor('answerCallbackQuery', 3);
      await fake.waitFor('getUpdates', 2);
      assert.equal(sentCalls(fake).length, 0);
    });
    assert.deepEqual(game.requests.map((r) => r.path), ['/internal/bot/due']);
  } finally { await game.close(); }
});

test('a failing answerCallbackQuery does not stop the tap', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    const logs = await withBot({ game, updates: [callbackQuery(70, 'mute')], setup: (fake) => fake.failWith('answerCallbackQuery', { code: 400, description: 'Bad Request: query is too old' }) }, async ({ fake }) => {
      await fake.waitFor('editMessageReplyMarkup', 1);
      assert.deepEqual(sentCalls(fake).map((c) => c.params.text), ['muted-1']);
    });
    assert.ok(logs.some((l) => /^answerCallbackQuery failed: answerCallbackQuery: 400 /.test(l)));
  } finally { await game.close(); }
});

// ---- the name choice (round 4, DECISIONS N1..N4) --------------------------------------------------------------------------------------------

/**
 * createEngagement against the stub game server and a recording Telegram `api` (the same seam createApi gives) that numbers its messages 100, 101, ...
 * (the fake Telegram answers every message with id 1, which cannot tell prompts apart). Updates are fed one by one and the queue is awaited, so "nothing
 * happened" is exact, with no waiting. `game` undefined = the engagement is off.
 */
function harness(game, { now, maxWaiting } = {}) {
  const calls = [];
  const logs = [];
  let nextId = 100;
  let failSends = 0;
  const api = {
    call: async (method, params) => {
      calls.push({ method, params });
      if (method !== 'sendMessage') return true;
      if (failSends > 0) { failSends--; throw new TelegramError('sendMessage', 400, 'Bad Request: chat not found'); }
      return { message_id: nextId++ };
    },
  };
  const serverApi = game && createServerApi({ baseUrl: game.base, secret: game.secret });
  const engagement = createEngagement({ api, serverApi, reporter: { report() {} }, data, url: URL_, log: (l) => logs.push(l), now, maxWaiting });
  return {
    engagement,
    logs,
    calls,
    failNextSend: () => { failSends++; },
    feed: async (...updates) => {
      for (const u of updates) await engagement.handleUpdate(u, { botUsername: 'b' });
      await engagement.idle();
    },
    sent: () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.params),
    texts: () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.params.text),
    /** the ids of the messages whose buttons were taken off, in order */
    edits: () => calls.filter((c) => c.method === 'editMessageReplyMarkup').map((c) => c.params.message_id),
  };
}

const typed = (id, text, from = PERSON) => privateMessage(id, text, 'private', from);
const createTap = (id, over = {}) => callbackQuery(id, 'create', { from: PERSON, ...over });
const nameTap = (id, name, over = {}) => callbackQuery(id, `name:${name}`, { from: PERSON, ...over });
const bodies = (game, path) => game.on(`/internal/bot/${path}`).map((r) => r.body);
/** Runs `body` against a fresh stub game server and always closes it. */
async function withGame(body) {
  const game = await startStubGameServer();
  try { await body(game); } finally { await game.close(); }
}

test('a typed name that is taken or invalid gets its reason and a FRESH set of names (a new name-options call); the old buttons come off and the wait goes on; a later name creates', async () => {
  await withGame(async (game) => {
    let round = 0;
    const set = (r) => [`A${r}`, `B${r}`, `C${r}`];
    game.setNameOptionsAnswer(() => ({ ok: true, names: set(++round) }));
    game.setCreateHeroAnswer((b) => (b.name === 'Taken_One' ? sampleCreateHero.nameTaken : b.name === 'x' ? sampleCreateHero.nameInvalid : createdAs(b)));
    const h = harness(game);

    await h.feed(createTap(1));
    assert.deepEqual(h.sent(), [namePrompt('name-prompt', set(1))]);
    assert.deepEqual(h.edits(), [], 'the nudge keeps its buttons');

    await h.feed(typed(2, 'Taken_One'));
    assert.deepEqual(h.sent()[1], namePrompt('name-taken', set(2)), 'the reason and three NEW names');
    assert.deepEqual(h.edits(), [100], 'the previous prompt loses its buttons');

    await h.feed(typed(3, 'x'));
    assert.deepEqual(h.sent()[2], namePrompt('name-invalid', set(3)));
    assert.deepEqual(h.edits(), [100, 101]);
    assert.equal(h.engagement.waitingCount(), 1, 'the wait goes on');

    await h.feed(typed(4, 'Good_Name'));
    assert.deepEqual(h.texts(), ['name-prompt', 'name-taken', 'name-invalid', 'done-1 <b>Good_Name</b>']);
    assert.deepEqual(h.sent()[3].reply_markup, ENTER_ONLY);
    assert.deepEqual(h.edits(), [100, 101, 102], 'the last prompt loses its buttons when the hero is made');
    assert.equal(h.engagement.waitingCount(), 0, 'success ends the wait');
    assert.equal(game.on('/internal/bot/name-options').length, 3, 'one fresh set per reason');
    assert.deepEqual(bodies(game, 'create-hero').map((b) => b.name), ['Taken_One', 'x', 'Good_Name'], 'the bot passed the texts on without judging them');
  });
});

test('a lost race (a tapped name that the server answers name_taken): nameLost with fresh buttons, the tapped prompt loses its buttons, the wait goes on', async () => {
  await withGame(async (game) => {
    let round = 0;
    game.setNameOptionsAnswer(() => ({ ok: true, names: [`A${++round}`, `B${round}`, `C${round}`] }));
    let first = true;
    game.setCreateHeroAnswer((b) => { if (first) { first = false; return sampleCreateHero.nameTaken; } return createdAs(b); });
    const h = harness(game);

    await h.feed(createTap(1), nameTap(2, 'A1', { messageId: 100 }));
    assert.deepEqual(h.sent(), [namePrompt('name-prompt', ['A1', 'B1', 'C1']), namePrompt('name-lost', ['A2', 'B2', 'C2'])]);
    assert.deepEqual(h.edits(), [100], 'the tapped prompt is also the remembered one: its buttons come off once');
    assert.equal(h.engagement.waitingCount(), 1);

    await h.feed(nameTap(3, 'B2', { messageId: 101 }));
    assert.deepEqual(h.texts(), ['name-prompt', 'name-lost', 'done-1 <b>B2</b>']);
    assert.deepEqual(h.edits(), [100, 101]);
    assert.deepEqual(bodies(game, 'create-hero'), [{ telegramId: 77, username: 'alice', name: 'A1' }, { telegramId: 77, username: 'alice', name: 'B2' }]);
  });
});

test('an old name button works without a wait (after a bot restart): the hero is made, and a lost name opens a new prompt that starts a wait', async () => {
  await withGame(async (game) => {
    game.setCreateHeroAnswer(sampleCreateHero.nameTaken);
    const h = harness(game);
    await h.feed(nameTap(1, 'Stale', { messageId: 300 }));
    assert.deepEqual(h.sent(), [namePrompt('name-lost')]);
    assert.deepEqual(h.edits(), [300], 'the old prompt that was tapped loses its buttons');
    assert.equal(h.engagement.waitingCount(), 1);
    game.setCreateHeroAnswer(createdAs);
    await h.feed(typed(2, 'Fresh_One'));
    assert.equal(h.texts()[1], 'done-1 <b>Fresh_One</b>');
  });
});

test('typed text outside a wait is ignored: no reply, no server call, no log line (never asked, expired, after a command, after success)', async () => {
  await withGame(async (game) => { // never asked
    const h = harness(game);
    await h.feed(typed(1, 'Bobby'), typed(2, 'a long chatty sentence about nothing'), typed(3, 'Maksim'));
    assert.equal(game.requests.length, 0, 'no server call');
    assert.deepEqual(h.calls, [], 'no reply and no edit');
    assert.deepEqual(h.logs, [], 'no log line per message');
  });

  await withGame(async (game) => { // expired by the injected clock; one millisecond earlier it still counts
    game.setCreateHeroAnswer(createdAs);
    let t = 5_000_000;
    const h = harness(game, { now: () => t });
    await h.feed(createTap(1));
    t += NAME_WAIT_MS - 1;
    await h.feed(typed(2, 'JustInTime'));
    assert.deepEqual(h.texts(), ['name-prompt', 'done-1 <b>JustInTime</b>']);

    await h.feed(createTap(3)); // a new prompt: a new wait
    const before = game.requests.length;
    const callsBefore = h.calls.length;
    t += NAME_WAIT_MS;
    assert.equal(h.engagement.waitingCount(), 1, 'the expired wait is dropped when it is read, not by a timer');
    await h.feed(typed(4, 'TooLate'));
    assert.equal(game.requests.length, before, 'no server call');
    assert.equal(h.calls.length, callsBefore, 'no reply, no edit');
    assert.equal(h.engagement.waitingCount(), 0);
    assert.deepEqual(bodies(game, 'create-hero').map((b) => b.name), ['JustInTime']);
  });

  for (const command of ['/start', '/help', '/play', '/notify', '/whatever', '/start@b payload']) {
    await withGame(async (game) => { // a command message ends the wait
      const h = harness(game);
      await h.feed(createTap(1));
      const before = game.requests.length;
      await h.feed(typed(2, command), typed(3, 'Bobby'));
      assert.equal(h.engagement.waitingCount(), 0, command);
      assert.equal(bodies(game, 'create-hero').length, 0, `${command}: the text after it is no name`);
      assert.equal(game.requests.length - before, command === '/notify' ? 1 : 0, `${command}: only /notify calls the server (mute)`);
    });
  }

  await withGame(async (game) => { // after success the chat is not waiting any more
    game.setCreateHeroAnswer(createdAs);
    const h = harness(game);
    await h.feed(createTap(1), nameTap(2, 'Maksim', { messageId: 100 }));
    const before = game.requests.length;
    const callsBefore = h.calls.length;
    await h.feed(typed(3, 'AnotherName'), typed(4, 'Maksimor'));
    assert.equal(game.requests.length, before);
    assert.equal(h.calls.length, callsBefore);
    assert.deepEqual(h.logs.filter((l) => /AnotherName|Maksimor/.test(l)), []);
  });
});

test('while a chat waits: a text in a group, from a bot or one that starts with a slash is never a name; only a command ends the wait', async () => {
  await withGame(async (game) => {
    game.setCreateHeroAnswer(createdAs);
    const h = harness(game);
    await h.feed(createTap(1));
    const before = game.requests.length;
    const callsBefore = h.calls.length;
    await h.feed(
      privateMessage(2, 'GroupName', 'supergroup', PERSON), privateMessage(3, 'BotName', 'private', { ...PERSON, is_bot: true }), typed(4, '/ spaced'), typed(5, '//'), typed(6, '   '),
      privateMessage(7, 'ChannelName', 'channel', PERSON), { update_id: 8, message: { message_id: 8, chat: { id: 77, type: 'private' }, from: PERSON, sticker: { file_id: 's' } } },
    );
    assert.equal(game.requests.length, before, 'none of them reached the server');
    assert.equal(h.calls.length, callsBefore, 'none got a reply');
    assert.equal(h.engagement.waitingCount(), 1, 'and the wait is still on');
    await h.feed(typed(9, 'RealName'));
    assert.equal(h.texts()[1], 'done-1 <b>RealName</b>');
  });
});

test('a create tap of a player who already has a hero: createExists with the Enter button, the tapped nudge loses its buttons, no wait; the later text is ignored', async () => {
  await withGame(async (game) => {
    game.setNameOptionsAnswer(sampleNameOptions.existing);
    const h = harness(game);
    await h.feed(createTap(1, { messageId: 500 }));
    assert.deepEqual(h.sent(), [{ chat_id: 77, text: `exists-1 <b>${HERO}</b>`, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: ENTER_ONLY }]);
    assert.deepEqual(h.edits(), [500]);
    assert.equal(h.engagement.waitingCount(), 0);
    await h.feed(typed(2, 'Maksim'));
    assert.equal(game.on('/internal/bot/create-hero').length, 0);
    assert.equal(h.sent().length, 1);
  });
});

test('a second create tap while waiting asks again and replaces the prompt: fresh names, the old prompt loses its buttons, the nudge never does; a hero made meanwhile ends the wait', async () => {
  await withGame(async (game) => {
    let round = 0;
    game.setNameOptionsAnswer(() => ({ ok: true, names: [`A${++round}`, `B${round}`, `C${round}`] }));
    const h = harness(game);
    await h.feed(createTap(1, { messageId: 500 }));
    await h.feed(createTap(2, { messageId: 500 }));
    assert.deepEqual(h.sent().map((p) => p.reply_markup.inline_keyboard[0][0].text), ['A1', 'A2']);
    assert.deepEqual(h.edits(), [100], 'only the previous prompt: the tapped nudge keeps its buttons');
    assert.equal(h.engagement.waitingCount(), 1);
    assert.equal(game.on('/internal/bot/create-hero').length, 0, 'asking twice makes no hero');

    game.setNameOptionsAnswer(sampleNameOptions.existing); // the hero was made elsewhere (the game itself) in between
    await h.feed(createTap(3, { messageId: 500 }));
    assert.equal(h.texts()[2], `exists-1 <b>${HERO}</b>`);
    assert.deepEqual(h.edits(), [100, 500, 101], 'the nudge, whose button was tapped, and the open prompt');
    assert.equal(h.engagement.waitingCount(), 0);
  });
});

test('a name that the server cannot take for another reason (a refusal, a bad answer, no answer) is createFail: the wait ends, the prompt loses its buttons, nothing is echoed', async () => {
  const scenarios = {
    'name_failed': [(g) => g.setCreateHeroAnswer({ ...sampleCreateHero.refused, reason: 'name_failed' }), /^create-hero refused \(name_failed\)$/],
    'disabled': [(g) => g.setCreateHeroAnswer(sampleCreateHero.refused), /^create-hero refused \(disabled\)$/],
    'a reason that holds the typed text': [(g) => g.setCreateHeroAnswer({ ok: false, reason: 'bad name Secret Name' }), /^create-hero refused \(unexpected answer\)$/],
    'ok without a hero name': [(g) => g.setCreateHeroAnswer({ ok: true, created: true }), /^create-hero refused \(unexpected answer\)$/],
    'a body that is not ours': [(g) => g.setCreateHeroAnswer({ hello: 'world' }), /^create-hero refused \(unexpected answer\)$/],
    'the server is restarting': [(g) => g.failNext(503, 1, '/internal/bot/create-hero'), /^create-hero failed: create-hero: 503 server_busy$/],
  };
  for (const via of ['button', 'typed']) {
    for (const [name, [arrange, logLine]] of Object.entries(scenarios)) {
      await withGame(async (game) => {
        const h = harness(game);
        await h.feed(createTap(1));
        arrange(game);
        await h.feed(via === 'button' ? nameTap(2, 'Secret_Name', { messageId: 100 }) : typed(2, 'Secret_Name'));
        assert.deepEqual(h.texts(), ['name-prompt', 'failed'], `${via}: ${name}`);
        assert.equal(h.sent()[1].reply_markup, undefined);
        assert.deepEqual(h.edits(), [100], `${via}: ${name}: the prompt loses its buttons`);
        assert.equal(h.engagement.waitingCount(), 0, `${via}: ${name}: the wait ends`);
        assert.ok(h.logs.some((l) => logLine.test(l)), `${via}: ${name}: ${h.logs.join(' | ')}`);
        assert.ok(!h.logs.join('\n').includes('Secret'), 'neither the name nor the server\'s words are logged');
        await h.feed(typed(3, 'Another_Try'));
        assert.equal(bodies(game, 'create-hero').length, 1, 'the wait is over: a later text is no name');
      });
    }
  }
});

test('a prompt that Telegram refuses changes nothing: the old wait and the old buttons stay, a first prompt starts no wait', async () => {
  await withGame(async (game) => {
    game.setCreateHeroAnswer(createdAs);
    const h = harness(game);
    h.failNextSend();
    await h.feed(createTap(1));
    assert.equal(h.engagement.waitingCount(), 0, 'nothing went out: nobody waits');
    assert.ok(h.logs.some((l) => /^namePrompt not sent: sendMessage: 400 /.test(l)));
    assert.deepEqual(h.edits(), []);

    await h.feed(createTap(2));
    assert.equal(h.engagement.waitingCount(), 1);
    h.failNextSend();
    await h.feed(createTap(3));
    assert.equal(h.engagement.waitingCount(), 1, 'the wait of the prompt that is on screen goes on');
    assert.deepEqual(h.edits(), [], 'its buttons are not taken off for a prompt nobody saw');
    await h.feed(typed(4, 'StillWorks'));
    assert.equal(h.texts().at(-1), 'done-1 <b>StillWorks</b>');
    assert.deepEqual(h.edits(), [100], 'the prompt that did go out');
  });
});

test('a tap and a text of one person are served in order even when the server is slow: the text sent right after the tap is a name once the prompt is out', async () => {
  await withGame(async (game) => {
    let release;
    const gate = new Promise((r) => { release = r; });
    game.setNameOptionsAnswer(async () => { await gate; return sampleNameOptions.options; });
    game.setCreateHeroAnswer(createdAs);
    const h = harness(game);
    await h.engagement.handleUpdate(createTap(1), { botUsername: 'b' });
    await game.waitFor('/internal/bot/name-options', 1);
    await h.engagement.handleUpdate(typed(2, 'EarlyBird'), { botUsername: 'b' });
    await nap(50);
    assert.equal(game.on('/internal/bot/create-hero').length, 0, 'the text waits behind the tap: nobody is waiting yet');
    release();
    await h.engagement.idle();
    assert.deepEqual(h.texts(), ['name-prompt', 'done-1 <b>EarlyBird</b>']);
    assert.deepEqual(bodies(game, 'create-hero').map((b) => b.name), ['EarlyBird']);

    // and the other way round: a command sent right after the tap ends the wait the tap started
    const h2 = harness(game);
    game.setNameOptionsAnswer(sampleNameOptions.options);
    await h2.feed(createTap(3), typed(4, '/help'), typed(5, 'LateBird'));
    assert.equal(h2.engagement.waitingCount(), 0);
    assert.equal(bodies(game, 'create-hero').length, 1, 'LateBird is no name');
  });
});

test('a typed name is cut to 64 characters (whole characters), a name button is sent as it came; neither is checked against the name rule', async () => {
  await withGame(async (game) => {
    game.setCreateHeroAnswer(createdAs);
    const h = harness(game);
    await h.feed(createTap(1), typed(2, `\u{1F600}${'Ж'.repeat(70)}`));
    const [{ name }] = bodies(game, 'create-hero');
    assert.equal(Array.from(name).length, 64);
    assert.equal(name, `\u{1F600}${'Ж'.repeat(63)}`, 'the emoji is one character, not two halves');

    await h.feed(createTap(3), nameTap(4, 'Ivanич!', { messageId: 101 }));
    assert.equal(bodies(game, 'create-hero')[1].name, 'Ivanич!');
    await h.feed(createTap(5), typed(6, 'Name With Spaces '));
    assert.equal(bodies(game, 'create-hero')[2].name, 'Name With Spaces');
  });
});

test('the wait list stays bounded: an expired wait is dropped when another starts, and past the limit the longest waiting chat is dropped', async () => {
  await withGame(async (game) => {
    game.setCreateHeroAnswer(createdAs);
    let t = 9_000_000;
    const h = harness(game, { now: () => (t += 1), maxWaiting: 3 });
    const tap = (id, who) => callbackQuery(id, 'create', { from: { id: who, username: `u${who}` }, chatId: who });
    const say = (id, who, text) => privateMessage(id, text, 'private', { id: who });
    await h.feed(tap(1, 1), tap(2, 2), tap(3, 3));
    assert.equal(h.engagement.waitingCount(), 3);
    await h.feed(tap(4, 4));
    assert.equal(h.engagement.waitingCount(), 3, 'the limit holds');
    await h.feed(say(5, 1, 'First_One'));
    assert.equal(game.on('/internal/bot/create-hero').length, 0, 'the longest waiting chat (1) was dropped to make room');
    await h.feed(say(6, 4, 'Fourth_One'));
    assert.deepEqual(bodies(game, 'create-hero'), [{ telegramId: 4, username: null, name: 'Fourth_One' }]);
    assert.equal(h.engagement.waitingCount(), 2);

    t += NAME_WAIT_MS * 2;
    await h.feed(tap(7, 9));
    assert.equal(h.engagement.waitingCount(), 1, 'everyone who ran out of time is gone; only the new wait is left');
  });
});

test('without the engagement (no secret or no data) a typed text, a name tap and a create tap do nothing; the taps are still answered', async () => {
  const h = harness(undefined);
  await h.feed(createTap(1), nameTap(2, 'Maksim'), typed(3, 'Maksim'), typed(4, '/help'));
  assert.deepEqual(h.calls.map((c) => c.method), ['answerCallbackQuery', 'answerCallbackQuery']);
  assert.deepEqual(h.logs, []);
  assert.equal(h.engagement.waitingCount(), 0);
});

test('a name button that is malformed, foreign, from a group or from a bot is answered and nothing else happens', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    await withBot({
      game,
      updates: [
        callbackQuery(60, 'name:'), callbackQuery(61, 'name:a b'), callbackQuery(62, `name:${'x'.repeat(49)}`), callbackQuery(63, 'names:Bob'),
        callbackQuery(64, 'name:Bob', { chatType: 'supergroup', chatId: -100 }), callbackQuery(65, 'name:Bob', { from: { id: 9, is_bot: true } }),
      ],
    }, async ({ fake }) => {
      await fake.waitFor('answerCallbackQuery', 6);
      await fake.waitFor('getUpdates', 2);
      assert.equal(sentCalls(fake).length, 0);
    });
    assert.deepEqual(game.requests.map((r) => r.path), ['/internal/bot/due'], 'no name-options, no create-hero');
  } finally { await game.close(); }
});

test('renderNameChoice: one button per name (label and name:<Name> data), the text of the kind, 1..3 names; anything a keyboard cannot carry is refused', () => {
  const ok = (over = {}) => renderNameChoice({ data, kind: 'namePrompt', chatId: 77, telegramId: 77, names: NAMES, ...over });
  assert.deepEqual(ok(), { ok: true, params: namePrompt('name-prompt') });
  assert.deepEqual(ok({ kind: 'nameTaken' }).params.text, 'name-taken');
  assert.deepEqual(ok({ kind: 'nameInvalid', chatId: 5 }).params.chat_id, 5);
  assert.deepEqual(ok({ names: ['Solo'] }).params.reply_markup, { inline_keyboard: [[{ text: 'Solo', callback_data: 'name:Solo' }]] });
  assert.equal(ok({ names: ['A_b', 'C_d'] }).params.reply_markup.inline_keyboard.length, 2);
  const fit = 'x'.repeat(48);
  assert.equal(Buffer.byteLength(`name:${fit}`), 53);
  assert.equal(ok({ names: [fit] }).ok, true, 'a name that a tap can be read back from');
  assert.equal(ok({ names: ['Иван'] }).ok, true, 'the name rule is not the bot\'s: non-Latin letters pass');
  for (const [names, reason] of [
    [undefined, /^names is not a list of 1\.\.3$/], ['Maksim', /^names is not a list/], [[], /^names is not a list/], [['A1', 'B2', 'C3', 'D4'], /^names is not a list/],
    [['A1', ''], /^name 2 is not a non-empty string$/], [[null], /^name 1 is not a non-empty string$/], [[5], /^name 1 is not a non-empty string$/], [[{ name: 'A1' }], /^name 1 is not a non-empty string$/],
    [['A1', 'x'.repeat(60)], /^name 2 does not fit 64 bytes of callback_data$/],
    [['Ж'.repeat(30)], /^name 1 does not fit 64 bytes of callback_data$/], // 5 + 60 bytes
    [['x'.repeat(49)], /^name 1 cannot be read back from a tap$/], [['Two Words'], /cannot be read back/], [['Tab\tName'], /cannot be read back/], [['Line\nBreak'], /cannot be read back/],
  ]) {
    const r = ok({ names });
    assert.equal(r.ok, false, JSON.stringify(names));
    assert.match(r.reason, reason);
  }
  assert.match(ok({ kind: 'nudge' }).reason, /not a name message kind/);
  assert.match(ok({ kind: 'constructor' }).reason, /not a name message kind/);
  assert.match(ok({ data: { ...data, messages: { ...data.messages, nameTaken: undefined } }, kind: 'nameTaken' }).reason, /no texts for kind "nameTaken"/);
  assert.match(ok({ data: { ...data, messages: { ...data.messages, namePrompt: { slots: [], texts: ['hi {hero}'] } } } }).reason, /no value for slot \{hero\}/, 'the name texts have no slots');
  assert.match(ok({ data: null }).reason, /no texts/);
  assert.deepEqual(NAME_KINDS, ['namePrompt', 'nameTaken', 'nameInvalid', 'nameLost']);
});

test('the four name kinds of the real messages.json render with the fixture names, every text of each, and carry the three buttons', () => {
  const real = loadEngagement({ log: (l) => assert.fail(`the committed data folder must load: ${l}`) });
  assert.ok(real);
  for (const kind of NAME_KINDS) {
    assert.ok(Array.isArray(real.messages[kind]?.texts) && real.messages[kind].texts.length > 0, `${kind} has texts`);
    for (let telegramId = 1; telegramId <= real.messages[kind].texts.length; telegramId++) { // the person id picks the variant
      const r = renderNameChoice({ data: real, kind, chatId: telegramId, telegramId, names: NAMES });
      assert.ok(r.ok, `${kind} variant ${telegramId % real.messages[kind].texts.length}: ${r.reason}`);
      assert.ok(!/[{}]/.test(r.params.text), `${kind}: a placeholder is left`);
      assert.equal(r.params.text, real.messages[kind].texts[telegramId % real.messages[kind].texts.length]);
      assert.deepEqual(r.params.reply_markup.inline_keyboard, nameRows(NAMES));
    }
  }
});

// ---- the server API: the D10 calls ----------------------------------------------------------------------------------------------------------

test('serverApi: due / sent / create-hero / mute have the D10 shapes, the secret only in the header, and bad arguments never leave the bot', async () => {
  const game = await startStubGameServer();
  try {
    const api = createServerApi({ baseUrl: game.base, secret: game.secret });
    assert.deepEqual(await api.getDue(), { messages: [], pollAfterSeconds: sampleDue.pollAfterSeconds });
    await api.getDue({ limit: 50 });
    assert.deepEqual(await api.postSent({ id: 5, ok: true }), { ok: true });
    await api.postSent({ id: 6, ok: false, errorCode: 403 });
    await api.postSent({ id: 7, ok: 0, errorCode: null });
    assert.deepEqual(await api.postCreateHero({ telegramId: 77, username: 'alice', name: HERO }), sampleCreateHero.created);
    await api.postCreateHero({ telegramId: 78, name: 'Maksim' });
    assert.deepEqual(await api.postMute({ telegramId: 77, muted: 1 }), { ok: true });
    assert.deepEqual(game.requests.map((r) => [r.method, r.path, r.query, r.body]), [
      ['GET', '/internal/bot/due', '?limit=20', null],
      ['GET', '/internal/bot/due', '?limit=50', null],
      ['POST', '/internal/bot/sent', '', { id: 5, ok: true }],
      ['POST', '/internal/bot/sent', '', { id: 6, ok: false, errorCode: 403 }],
      ['POST', '/internal/bot/sent', '', { id: 7, ok: false }],
      ['POST', '/internal/bot/create-hero', '', { telegramId: 77, username: 'alice', name: HERO }],
      ['POST', '/internal/bot/create-hero', '', { telegramId: 78, username: null, name: 'Maksim' }],
      ['POST', '/internal/bot/mute', '', { telegramId: 77, muted: true }],
    ]);
    for (const r of game.requests) assert.equal(r.headers['x-bot-secret'], game.secret);
    for (const bad of [
      () => api.getDue({ limit: 0 }), () => api.getDue({ limit: 51 }), () => api.getDue({ limit: 2.5 }),
      () => api.postSent({ id: 0, ok: true }), () => api.postSent({ id: '5', ok: true }), () => api.postSent({ id: 5, ok: true, errorCode: '403' }), () => api.postSent({ id: 5, ok: true, errorCode: 4.5 }),
      () => api.postCreateHero({ telegramId: 0, name: 'Maksim' }), () => api.postCreateHero({}), () => api.postMute({ telegramId: -1, muted: true }), () => api.postMute({ telegramId: '77', muted: true }),
    ]) assert.throws(bad, TypeError);
    assert.equal(game.requests.length, 8, 'nothing was sent for a bad argument');
  } finally { await game.close(); }
});

test('serverApi: name-options has the N2 body, create-hero always carries the name and refuses to be called without one, the secret stays in the header, and bad arguments never leave the bot', async () => {
  const game = await startStubGameServer();
  try {
    const api = createServerApi({ baseUrl: game.base, secret: game.secret });
    assert.deepEqual(await api.postNameOptions({ telegramId: 77, firstName: 'Maksim', username: 'alice' }), sampleNameOptions.options);
    await api.postNameOptions({ telegramId: 78 });
    await api.postNameOptions({ telegramId: 79, firstName: '', username: 5 });
    game.setNameOptionsAnswer(sampleNameOptions.existing);
    assert.deepEqual(await api.postNameOptions({ telegramId: 80, firstName: null, username: 'bob' }), sampleNameOptions.existing);
    game.setNameOptionsAnswer(sampleNameOptions.refused);
    assert.deepEqual(await api.postNameOptions({ telegramId: 81 }), sampleNameOptions.refused);

    assert.deepEqual(await api.postCreateHero({ telegramId: 77, username: 'alice', name: 'Maksimor' }), { ok: true, created: true, heroName: 'Maksimor' }, 'the stub makes the hero with the name it was sent');
    game.setCreateHeroAnswer(sampleCreateHero.nameTaken);
    assert.deepEqual(await api.postCreateHero({ telegramId: 79, username: null, name: 'Taken_One' }), sampleCreateHero.nameTaken, 'a refusal is an answer, not an exception');

    assert.deepEqual(game.requests.map((r) => [r.method, r.path, r.query, r.body]), [
      ['POST', '/internal/bot/name-options', '', { telegramId: 77, firstName: 'Maksim', username: 'alice' }],
      ['POST', '/internal/bot/name-options', '', { telegramId: 78 }],
      ['POST', '/internal/bot/name-options', '', { telegramId: 79 }],
      ['POST', '/internal/bot/name-options', '', { telegramId: 80, username: 'bob' }],
      ['POST', '/internal/bot/name-options', '', { telegramId: 81 }],
      ['POST', '/internal/bot/create-hero', '', { telegramId: 77, username: 'alice', name: 'Maksimor' }],
      ['POST', '/internal/bot/create-hero', '', { telegramId: 79, username: null, name: 'Taken_One' }],
    ]);
    for (const r of game.requests) assert.equal(r.headers['x-bot-secret'], game.secret);
    const sent = game.requests.length;
    for (const bad of [
      () => api.postNameOptions({ telegramId: 0 }), () => api.postNameOptions({}), () => api.postNameOptions({ telegramId: '77' }), () => api.postNameOptions({ telegramId: -5, firstName: 'Maksim' }),
      () => api.postCreateHero({ telegramId: 77, name: 5 }), () => api.postCreateHero({ telegramId: 77, name: { toString: () => 'Hero' } }), () => api.postCreateHero({ telegramId: 0, name: 'Maksim' }),
      // never nameless: an empty or missing name must not turn into a name the server generates
      () => api.postCreateHero({ telegramId: 77 }), () => api.postCreateHero({ telegramId: 77, username: 'alice' }), () => api.postCreateHero({ telegramId: 77, name: undefined }),
      () => api.postCreateHero({ telegramId: 77, name: null }), () => api.postCreateHero({ telegramId: 77, name: '' }), () => api.postCreateHero({ telegramId: 77, name: [] }),
    ]) assert.throws(bad, TypeError);
    assert.equal(game.requests.length, sent, 'nothing was sent for a bad argument');
  } finally { await game.close(); }
});

test('serverApi: name-options has the longer database timeout of create-hero, and its 503 / 429 are retryable errors the bot logs as a failure', async () => {
  const slow = async (_url, options) => {
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 150);
      options.signal.addEventListener('abort', () => { clearTimeout(t); reject(options.signal.reason); });
    });
    return new Response(JSON.stringify(sampleNameOptions.options));
  };
  const api = createServerApi({ baseUrl: 'http://x.test', secret: 's'.repeat(32), fetchImpl: slow, timeoutMs: 40, createHeroTimeoutMs: 5000 });
  await assert.rejects(api.postMute({ telegramId: 77, muted: true }), (e) => e instanceof ServerApiError && e.status === 0);
  assert.deepEqual(await api.postNameOptions({ telegramId: 77 }), sampleNameOptions.options);

  const unavailable = createServerApi({ baseUrl: 'http://x.test', secret: 's'.repeat(32), fetchImpl: async () => new Response('{"error":"engagement_data_unavailable"}', { status: 503 }) });
  await assert.rejects(unavailable.postNameOptions({ telegramId: 77 }), (e) => e.status === 503 && e.code === 'engagement_data_unavailable' && e.retryable === true && e.message === 'name-options: 503 engagement_data_unavailable');
});

test('serverApi: create-hero has its own, longer timeout than the other calls; an unknown id of /sent (404) is not retryable', async () => {
  const slow = async (_url, options) => {
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 150);
      options.signal.addEventListener('abort', () => { clearTimeout(t); reject(options.signal.reason); });
    });
    return new Response(JSON.stringify(sampleCreateHero.created));
  };
  const api = createServerApi({ baseUrl: 'http://x.test', secret: 's'.repeat(32), fetchImpl: slow, timeoutMs: 40, createHeroTimeoutMs: 5000 });
  await assert.rejects(api.postMute({ telegramId: 77, muted: true }), (e) => e instanceof ServerApiError && e.status === 0 && e.retryable);
  assert.deepEqual(await api.postCreateHero({ telegramId: 77, name: HERO }), sampleCreateHero.created);

  const unknown = createServerApi({ baseUrl: 'http://x.test', secret: 's'.repeat(32), fetchImpl: async () => new Response('{"error":"not_found"}', { status: 404 }) });
  await assert.rejects(unknown.postSent({ id: 99, ok: true }), (e) => e.status === 404 && e.code === 'not_found' && e.retryable === false);
});

test('a bot-chat user who blocks the bot after a nudge is still reported blocked (my_chat_member) next to the due traffic', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.queueDue([due()]);
  try {
    await withBot({ game, updates: [myChatMember(80, 'kicked')] }, async ({ fake }) => {
      await game.waitFor('/internal/bot/blocked', 1);
      await game.waitFor('/internal/bot/sent', 1);
      await fake.waitFor('sendMessage', 1);
    });
    assert.deepEqual(game.on('/internal/bot/blocked').map((r) => r.body), [{ telegramId: 77, blocked: true }]);
  } finally { await game.close(); }
});

test('bot.mjs as a program: loads the real data folder, polls the stub game server and sends the nudge through the fake Telegram', { timeout: 30000 }, async () => {
  const game = await startStubGameServer();
  const fake = await startFakeTelegram();
  game.queueDue([due({ id: 91, telegramId: 55, variant: 55 })]);
  const env = { ...process.env, Telegram__BotToken: fake.token, TELEGRAM_API_BASE: fake.base, Bot__InternalSecret: game.secret, WEBRPG_SERVER_URL: game.base };
  delete env.WEBRPG_ENGAGEMENT_DATA;
  const child = spawn(process.execPath, [resolve(here, '..', 'bot.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  try {
    await fake.waitFor('sendMessage', 1);
    await game.waitFor('/internal/bot/sent', 1);
    const real = loadEngagementData(DEFAULT_ENGAGEMENT_DATA_DIR);
    assert.equal(sentCalls(fake)[0].params.text, real.messages.nudge.texts[55 % real.messages.nudge.texts.length]);
    assert.deepEqual(sentReports(game), [{ id: 91, ok: true }]);
    assert.match(output, /engagement data from /);
    assert.ok(!output.includes(fake.token) && !output.includes(game.secret), 'neither the token nor the secret is printed');
  } finally {
    if (child.exitCode === null) { child.kill(); await new Promise((r) => child.once('close', r)); }
    await fake.close();
    await game.close();
  }
});
