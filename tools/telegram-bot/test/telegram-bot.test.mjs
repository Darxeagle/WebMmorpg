import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCalls, botfatherSheet } from '../apply.mjs';
import { parseCommand, respond, runBot } from '../bot.mjs';
import { DEFAULT_TEXTS_PATH, loadBotToken, repoRoot } from '../config.mjs';
import { createApi, TelegramError } from '../telegram.mjs';
import { LIMITS, loadTexts, validateTexts } from '../texts.mjs';
import { privateMessage, startFakeTelegram } from './fakeTelegram.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const realTexts = loadTexts(DEFAULT_TEXTS_PATH);
const URL_ = 'https://example.test/play/';
// Synthetic texts, so the tests do not break when the Game Designer rewrites texts.json.
const texts = {
  name: 'Name', shortDescription: 'short', description: 'long', welcome: '<b>Hi</b>', playButton: 'Go', help: '<i>help</i>',
  commands: [{ command: 'start', description: 'S' }, { command: 'play', description: 'Open it' }, { command: 'help', description: 'H' }],
  menuButtonText: 'Go', miniApp: { title: 't', description: 'd', shortName: 'play' }, pitch: 'p',
};

test('the real texts.json passes every limit', () => {
  const { errors } = validateTexts(realTexts);
  assert.deepEqual(errors, []);
});

test('validateTexts catches limit breaks', () => {
  const bad = { ...texts, name: 'x'.repeat(65), welcome: '<b>open', menuButtonText: 'x'.repeat(17), description: 'Lineage', commands: [{ command: 'Start', description: '' }, { command: 'admin', description: 'x' }], miniApp: { ...texts.miniApp, shortName: 'Play!' } };
  const text = validateTexts(bad).errors.join('\n');
  for (const needle of ['name: 65', 'unclosed <b>', 'menuButtonText: 17', 'Lineage', 'commands[0].command', 'commands[0].description', 'not answered by bot.mjs', 'shortName']) assert.match(text, new RegExp(needle.replace(/[[\]().]/g, '\\$&')));
  assert.deepEqual(validateTexts(texts).errors, []);
});

test('validateTexts: welcomePlayOnly is optional; present, it has the limit and the HTML rules of welcome', () => {
  assert.deepEqual(validateTexts(texts).errors, [], 'absent is fine');
  assert.deepEqual(validateTexts({ ...texts, welcomePlayOnly: '<b>Just play</b>' }).errors, []);
  assert.equal(validateTexts({ ...texts, welcomePlayOnly: '<b>Just play</b>' }).counts.welcomePlayOnly, `16/${LIMITS.welcome}`);
  const errors = (value) => validateTexts({ ...texts, welcomePlayOnly: value }).errors.join('\n');
  assert.match(errors('x'.repeat(LIMITS.welcome + 1)), /welcomePlayOnly: 1001 characters, limit 1000/);
  assert.equal(errors('x'.repeat(LIMITS.welcome)), '', 'exactly the limit is accepted');
  assert.match(errors('<b>open'), /welcomePlayOnly: unclosed <b>/);
  assert.match(errors('a & b'), /welcomePlayOnly: a bare "&"/);
  assert.match(errors(''), /welcomePlayOnly: empty/);
  assert.match(errors(7), /welcomePlayOnly: missing or not a string/);
  assert.match(errors('Lineage clone'), /welcomePlayOnly: contains "Lineage"/);
});

test('respond: /start text follows the keyboard: welcome with the create button, welcomePlayOnly (when present and not blank) without it', () => {
  const pack = { ...texts, welcomePlayOnly: '<i>Only play</i>' };
  const ctx = { texts: pack, url: URL_, botUsername: 'b' };
  const withCreate = respond(privateMessage(1, '/start'), { ...ctx, createLabel: 'Create' });
  assert.equal(withCreate.params.text, pack.welcome);
  assert.deepEqual(withCreate.params.reply_markup.inline_keyboard[1], [{ text: 'Create', callback_data: 'create' }]);
  const playOnly = respond(privateMessage(2, '/start'), ctx);
  assert.equal(playOnly.params.text, pack.welcomePlayOnly);
  assert.equal(playOnly.params.reply_markup.inline_keyboard.length, 1);
  for (const blank of [undefined, '', '  ', 5]) assert.equal(respond(privateMessage(3, '/start'), { ...ctx, texts: { ...texts, welcomePlayOnly: blank } }).params.text, texts.welcome, `welcomePlayOnly ${JSON.stringify(blank)}`);
  // /play and /help are not touched
  assert.equal(respond(privateMessage(4, '/help'), ctx).params.text, texts.help);
  assert.equal(respond(privateMessage(5, '/play'), ctx).params.text, 'Open it');
});

test('parseCommand', () => {
  assert.deepEqual(parseCommand('/start', 'b'), { command: 'start', args: '' });
  assert.deepEqual(parseCommand('/Start@B x y', 'b'), { command: 'start', args: 'x y' });
  assert.equal(parseCommand('/start@other_bot', 'b'), null);
  assert.equal(parseCommand('hello', 'b'), null);
});

test('respond: /start has the welcome text and a web_app Play button; /play and /help too; groups and chatter get nothing', () => {
  const ctx = { texts, url: URL_, botUsername: 'b' };
  const start = respond(privateMessage(1, '/start'), ctx);
  assert.equal(start.method, 'sendMessage');
  assert.equal(start.params.text, texts.welcome);
  assert.equal(start.params.parse_mode, 'HTML');
  assert.deepEqual(start.params.reply_markup.inline_keyboard, [[{ text: 'Go', web_app: { url: URL_ } }]]);
  assert.equal(respond(privateMessage(2, '/play'), ctx).params.text, 'Open it');
  const help = respond(privateMessage(3, '/help'), ctx);
  assert.equal(help.params.text, texts.help);
  assert.equal(help.params.reply_markup.inline_keyboard[0][0].web_app.url, URL_);
  assert.equal(respond(privateMessage(4, 'just text'), ctx), null);
  assert.equal(respond(privateMessage(5, '/unknown'), ctx), null);
  assert.equal(respond(privateMessage(6, '/start', 'supergroup'), ctx), null);
});

test('the service against a fake Telegram: /start and /help are answered, others ignored', async () => {
  const fake = await startFakeTelegram();
  const ac = new AbortController();
  const logs = [];
  try {
    fake.push(privateMessage(10, '/start'));
    fake.push(privateMessage(11, 'chatter'));
    fake.push(privateMessage(12, '/help'));
    const done = runBot({ api: createApi({ token: fake.token, base: fake.base }), texts, url: URL_, log: (l) => logs.push(l), signal: ac.signal, pollSeconds: 1 });
    await fake.waitFor('sendMessage', 2);
    await fake.waitFor('getUpdates', 2); // the next poll carries the new offset
    ac.abort();
    await done;
    const sent = fake.calls.filter((c) => c.method === 'sendMessage');
    assert.equal(sent.length, 2);
    assert.equal(sent[0].params.text, texts.welcome);
    assert.equal(sent[0].params.reply_markup.inline_keyboard[0][0].web_app.url, URL_);
    assert.equal(sent[1].params.text, texts.help);
    // the offset moved past the processed updates
    assert.ok(fake.calls.filter((c) => c.method === 'getUpdates').some((c) => c.params.offset === 13));
    assert.ok(!logs.join('\n').includes(fake.token));
  } finally { ac.abort(); await fake.close(); }
});

test('a wrong token is a 401 that stops the service, and the error text never carries the token', async () => {
  const fake = await startFakeTelegram();
  const secret = '999999:SECRET_SHOULD_NOT_LEAK';
  try {
    await assert.rejects(runBot({ api: createApi({ token: secret, base: fake.base }), texts, url: URL_, log: () => {} }), (e) => e instanceof TelegramError && e.code === 401 && !e.message.includes(secret));
    await assert.rejects(createApi({ token: secret, base: 'http://127.0.0.1:1' }).call('getMe'), (e) => !e.message.includes(secret) && !String(e.cause ?? '').includes(secret));
  } finally { await fake.close(); }
});

test('apply --send path: the calls land and read back equal on a fake Telegram', async () => {
  const fake = await startFakeTelegram();
  try {
    const api = createApi({ token: fake.token, base: fake.base });
    for (const c of buildCalls(texts, URL_)) {
      await api.call(c.method, c.params);
      assert.equal(c.verify.pick(await api.call(c.verify.method)), c.verify.expect, c.method);
    }
    assert.deepEqual(fake.profile.menu, { type: 'web_app', text: 'Go', web_app: { url: URL_ } });
  } finally { await fake.close(); }
});

test('apply.mjs dry run: offline, no token needed, first line says nothing is sent', () => {
  const env = { ...process.env, Telegram__BotToken: '', WEBRPG_TELEGRAM_BOT_TOKEN: '', TELEGRAM_API_BASE: 'http://127.0.0.1:1' };
  const r = spawnSync(process.execPath, [resolve(here, '..', 'apply.mjs')], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout.split('\n')[0], /^DRY RUN: offline, nothing is sent/);
  assert.match(r.stdout, /setMyName/);
  assert.match(r.stdout, /setChatMenuButton/);
});

test('botfatherSheet takes every text from the pack', () => {
  const sheet = botfatherSheet(texts, URL_, 'assets');
  for (const v of [texts.miniApp.title, texts.miniApp.description, texts.miniApp.shortName, URL_, texts.name, texts.shortDescription, texts.description, 'play - Open it']) assert.ok(sheet.includes(v), v);
});

test('apply.mjs --botfather names picture files that exist in the repository, and no .claude path', () => {
  const env = { ...process.env, Telegram__BotToken: '', WEBRPG_TELEGRAM_BOT_TOKEN: '' };
  const r = spawnSync(process.execPath, [resolve(here, '..', 'apply.mjs'), '--botfather'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const files = [...r.stdout.matchAll(/^file: (\S+)$/gm)].map((m) => m[1]);
  assert.equal(files.length, 3, r.stdout);
  for (const f of files) assert.ok(existsSync(resolve(repoRoot, f)), `the sheet names ${f}, which is not there`);
  assert.doesNotMatch(r.stdout, /\.claude/);
});

test('loadBotToken reads the environment first, then user-secrets, and reports only the source', () => {
  assert.deepEqual(loadBotToken({ env: { Telegram__BotToken: ' 1:abc ' } }), { token: '1:abc', source: 'environment Telegram__BotToken' });
  const spawn = () => ({ status: 0, stdout: 'Other:Key = x\r\nTelegram:BotToken = 2:def\r\n' });
  assert.deepEqual(loadBotToken({ env: {}, spawn }), { token: '2:def', source: 'dotnet user-secrets (server/src)' });
  assert.equal(loadBotToken({ env: {}, spawn: () => ({ status: 1, stdout: '' }) }), null);
});
