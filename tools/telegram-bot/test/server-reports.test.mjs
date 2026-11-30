// The bot's reports to the game server (DECISIONS D4 / D7): the pure mapping from an update to a report, the server API client, and
// the whole service against a fake Telegram and a stub game server. Nothing here reaches a real Telegram or a real game server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReporter, reportFor, respond, runBot } from '../bot.mjs';
import { createServerApi, ServerApiError } from '../serverApi.mjs';
import { createApi } from '../telegram.mjs';
import { myChatMember, privateMessage, startFakeTelegram } from './fakeTelegram.mjs';
import { startStubGameServer } from './stubGameServer.mjs';

const URL_ = 'https://example.test/play/';
const texts = {
  name: 'Name', shortDescription: 'short', description: 'long', welcome: '<b>Hi</b>', playButton: 'Go', help: '<i>help</i>',
  commands: [{ command: 'start', description: 'S' }, { command: 'play', description: 'Open it' }, { command: 'help', description: 'H' }],
  menuButtonText: 'Go', miniApp: { title: 't', description: 'd', shortName: 'play' }, pitch: 'p',
};
const DEAD = 'http://127.0.0.1:1'; // nothing listens there
const FAST = [5, 5, 5]; // retry pauses, so a test does not wait seconds

const until = async (cond, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for a condition');
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Runs the service until `body` is done, then stops it; returns the log lines. */
async function withBot({ serverApi, retryDelaysMs = FAST, updates }, body) {
  const fake = await startFakeTelegram();
  const ac = new AbortController();
  const logs = [];
  try {
    for (const u of updates) fake.push(u);
    const done = runBot({ api: createApi({ token: fake.token, base: fake.base }), texts, url: URL_, log: (l) => logs.push(l), signal: ac.signal, pollSeconds: 1, serverApi, retryDelaysMs });
    await body({ fake, logs });
    ac.abort();
    await done;
    assert.ok(!logs.join('\n').includes(fake.token), 'the token is never logged');
    return logs;
  } finally { ac.abort(); await fake.close(); }
}

test('reportFor: a private command message (/start /play /help /notify) is a Start with id and username; other updates are not reported', () => {
  const ctx = { botUsername: 'b' };
  assert.deepEqual(reportFor(privateMessage(1, '/start', 'private', { id: 77, username: 'alice' }), ctx), { kind: 'started', telegramId: 77, username: 'alice' });
  assert.deepEqual(reportFor(privateMessage(2, '/start game', 'private', { id: 78 }), ctx), { kind: 'started', telegramId: 78, username: null });
  assert.deepEqual(reportFor(privateMessage(3, '/Start@B', 'private', { id: 79 }), ctx), { kind: 'started', telegramId: 79, username: null });
  // D10: a message the person sent opens the chat, whatever the command
  for (const text of ['/help', '/play', '/notify', '/Notify@B', '/play now']) {
    assert.deepEqual(reportFor(privateMessage(5, text, 'private', { id: 80, username: 'bob' }), ctx), { kind: 'started', telegramId: 80, username: 'bob' }, text);
  }
  for (const u of [
    privateMessage(4, '/start@other_bot'), privateMessage(5, '/notify@other_bot'), privateMessage(6, '/unknown'), privateMessage(7, 'hello'),
    privateMessage(8, '/start', 'supergroup'), privateMessage(8, '/notify', 'supergroup'), privateMessage(9, '/start', 'private', { id: 5, is_bot: true }), privateMessage(10, '/start', 'private', null),
    { update_id: 11, message: { chat: { id: 1, type: 'private' }, from: { id: 1 } } }, // no text (a photo, a sticker)
    { update_id: 12 },
  ]) assert.equal(reportFor(u, ctx), null, JSON.stringify(u));
});

test('reportFor: my_chat_member kicked / member in a private chat is a block / an unblock; the rest is ignored', () => {
  assert.deepEqual(reportFor(myChatMember(1, 'kicked')), { kind: 'blocked', telegramId: 77, blocked: true });
  assert.deepEqual(reportFor(myChatMember(2, 'member')), { kind: 'blocked', telegramId: 77, blocked: false });
  for (const u of [
    myChatMember(3, 'kicked', 'supergroup', -100123), myChatMember(4, 'member', 'group', -5), myChatMember(5, 'member', 'channel', -7),
    myChatMember(6, 'left'), myChatMember(7, 'administrator'), myChatMember(8, 'restricted'), myChatMember(9, 'kicked', 'private', 0),
  ]) assert.equal(reportFor(u), null, JSON.stringify(u));
});

test('respond is untouched by the reports: it never answers a my_chat_member and /start still replies as before', () => {
  const ctx = { texts, url: URL_, botUsername: 'b' };
  assert.equal(respond(myChatMember(1, 'kicked'), ctx), null);
  const start = respond(privateMessage(2, '/start', 'private', { id: 77, username: 'alice' }), ctx);
  assert.equal(start.params.text, texts.welcome);
  assert.deepEqual(start.params.reply_markup.inline_keyboard, [[{ text: 'Go', web_app: { url: URL_ } }]]);
});

test('a Start is reported with id and username and the reply is unchanged', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    const serverApi = createServerApi({ baseUrl: game.base, secret: game.secret });
    const logs = await withBot({ serverApi, updates: [privateMessage(10, '/start', 'private', { id: 77, username: 'alice' })] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1);
      await game.waitFor('/internal/bot/started', 1);
      await fake.waitFor('getUpdates', 2);
      const sent = fake.calls.filter((c) => c.method === 'sendMessage');
      assert.equal(sent.length, 1);
      assert.deepEqual(sent[0].params, respond(privateMessage(10, '/start', 'private', { id: 77, username: 'alice' }), { texts, url: URL_, botUsername: 'fake_test_bot' }).params);
      assert.equal(sent[0].params.text, texts.welcome);
      assert.deepEqual(fake.calls.find((c) => c.method === 'getUpdates').params.allowed_updates, ['message', 'my_chat_member', 'callback_query']);
    });
    assert.equal(game.requests.length, 1);
    const [r] = game.requests;
    assert.equal(r.method, 'POST');
    assert.equal(r.path, '/internal/bot/started');
    assert.equal(r.headers['x-bot-secret'], game.secret);
    assert.deepEqual(r.body, { telegramId: 77, username: 'alice' });
    assert.ok(!logs.join('\n').includes(game.secret), 'the secret is never logged');
    assert.ok(logs.some((l) => l.startsWith('started -> game server')));
  } finally { await game.close(); }
});

test('a Start whose first attempts fail is retried until the server answers, without a word in the log', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.failNext(503, 2);
  try {
    const logs = await withBot({ serverApi: createServerApi({ baseUrl: game.base, secret: game.secret }), updates: [privateMessage(10, '/start')] }, async ({ logs }) => {
      await until(() => logs.some((l) => l.startsWith('started -> game server')));
    });
    assert.equal(game.requests.filter((r) => r.path === '/internal/bot/started').length, 3);
    assert.ok(!logs.some((l) => /not reported/.test(l)));
  } finally { await game.close(); }
});

test('the retry gives up quietly: bounded attempts, one log line per report, the service keeps answering', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.failNext(500, 20);
  try {
    const logs = await withBot({ serverApi: createServerApi({ baseUrl: game.base, secret: game.secret }), updates: [privateMessage(10, '/start'), privateMessage(11, '/help')] }, async ({ fake, logs }) => {
      await fake.waitFor('sendMessage', 2);
      await until(() => logs.filter((l) => /not reported/.test(l)).length === 2);
    });
    assert.equal(game.requests.length, 8, 'for each of the two reports: the first try and the three retries');
    const lines = logs.filter((l) => /not reported/.test(l));
    assert.equal(lines.length, 2);
    for (const line of lines) assert.match(line, /^started not reported to the game server after 4 attempt\(s\): started: 500 server_busy$/);
  } finally { await game.close(); }
});

test('a rejected secret (401) is not retried and costs one log line', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    const wrong = 'wrong-secret-9876543210-9876543210-xx';
    const logs = await withBot({ serverApi: createServerApi({ baseUrl: game.base, secret: wrong }), updates: [privateMessage(10, '/start')] }, async ({ logs }) => {
      await until(() => logs.some((l) => /not reported/.test(l)));
    });
    assert.equal(game.requests.length, 1);
    assert.match(logs.find((l) => /not reported/.test(l)), /after 1 attempt\(s\): started: 401 unauthorized$/);
    assert.ok(!logs.join('\n').includes(wrong));
  } finally { await game.close(); }
});

test('a dead game server never delays the reply, and stopping the bot ends a waiting retry at once', { timeout: 20000 }, async () => {
  const serverApi = createServerApi({ baseUrl: DEAD, secret: 'any-secret-0123456789-0123456789-xx' });
  const started = Date.now();
  await withBot({ serverApi, retryDelaysMs: [60000, 60000, 60000], updates: [privateMessage(10, '/start'), privateMessage(11, '/help')] }, async ({ fake }) => {
    await fake.waitFor('sendMessage', 2); // both replies, although the first report is still waiting for its retry
    await fake.waitFor('getUpdates', 2);
  });
  assert.ok(Date.now() - started < 10000, 'the abort ended the 60 s pause');
});

test('my_chat_member kicked / member in a private chat are reported in order and get no reply', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    await withBot({ serverApi: createServerApi({ baseUrl: game.base, secret: game.secret }), updates: [myChatMember(20, 'kicked'), myChatMember(21, 'member')] }, async ({ fake }) => {
      await game.waitFor('/internal/bot/blocked', 2);
      await fake.waitFor('getUpdates', 2);
      assert.equal(fake.calls.filter((c) => c.method === 'sendMessage').length, 0);
    });
    assert.deepEqual(game.requests.map((r) => [r.method, r.path, r.body]), [
      ['POST', '/internal/bot/blocked', { telegramId: 77, blocked: true }],
      ['POST', '/internal/bot/blocked', { telegramId: 77, blocked: false }],
    ]);
    assert.equal(game.requests[0].headers['x-bot-secret'], game.secret);
  } finally { await game.close(); }
});

test('reports about one person stay in order even when the first has to be retried', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  game.failNext(503, 1);
  try {
    await withBot({ serverApi: createServerApi({ baseUrl: game.base, secret: game.secret }), updates: [privateMessage(10, '/start'), myChatMember(11, 'kicked')] }, async () => {
      await game.waitFor('/internal/bot/blocked', 1);
    });
    assert.deepEqual(game.requests.map((r) => r.path), ['/internal/bot/started', '/internal/bot/started', '/internal/bot/blocked']);
  } finally { await game.close(); }
});

test('a my_chat_member of a group, channel or other status is ignored: no call to the game server', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    await withBot({ serverApi: createServerApi({ baseUrl: game.base, secret: game.secret }), updates: [myChatMember(30, 'kicked', 'supergroup', -100500), myChatMember(31, 'member', 'channel', -200), myChatMember(32, 'left'), privateMessage(33, '/help')] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 1); // the /help after them proves the batch was processed
      await fake.waitFor('getUpdates', 2);
      await game.waitFor('/internal/bot/started', 1);
    });
    assert.deepEqual(game.requests.map((r) => r.path), ['/internal/bot/started'], 'only the /help of the private chat is reported (as a Start); the groups and the channel are not');
  } finally { await game.close(); }
});

test('without a secret nothing is sent to the game server and one log line says so; the bot still answers', { timeout: 20000 }, async () => {
  const game = await startStubGameServer();
  try {
    const logs = await withBot({ serverApi: undefined, updates: [privateMessage(10, '/start'), myChatMember(11, 'kicked'), privateMessage(12, '/start')] }, async ({ fake }) => {
      await fake.waitFor('sendMessage', 2);
      await fake.waitFor('getUpdates', 2);
    });
    assert.equal(game.requests.length, 0);
    assert.equal(logs.filter((l) => /Bot__InternalSecret/.test(l)).length, 1);
  } finally { await game.close(); }
});

test('the reporter drops new reports past its cap, with one log line, and idle() waits for the rest', { timeout: 20000 }, async () => {
  const sent = [];
  const logs = [];
  const serverApi = { postStarted: async (r) => { sent.push(r.telegramId); return {}; }, postBlocked: async () => ({}) };
  const reporter = createReporter({ serverApi, log: (l) => logs.push(l), maxPending: 2 });
  for (const id of [1, 2, 3, 4]) reporter.report({ kind: 'started', telegramId: id, username: null });
  await reporter.idle();
  assert.deepEqual(sent, [1, 2]);
  assert.equal(logs.filter((l) => /piling up/.test(l)).length, 1);
});

test('serverApi: the calls have the D4 shapes and carry the secret only in the header', async () => {
  const game = await startStubGameServer();
  try {
    const api = createServerApi({ baseUrl: `${game.base}/`, secret: game.secret }); // a trailing slash is fine
    assert.deepEqual(await api.postStarted({ telegramId: 5, username: undefined }), { reachable: false, firstStart: true, canCreate: false });
    assert.deepEqual(await api.postBlocked({ telegramId: 5, blocked: 1 }), { ok: true });
    assert.equal((await api.getStats({ days: 7 })).days.length, 2);
    assert.deepEqual(game.requests.map((r) => [r.method, r.path, r.query, r.body]), [
      ['POST', '/internal/bot/started', '', { telegramId: 5, username: null }],
      ['POST', '/internal/bot/blocked', '', { telegramId: 5, blocked: true }],
      ['GET', '/internal/bot/stats', '?days=7', null],
    ]);
    for (const r of game.requests) {
      assert.equal(r.headers['x-bot-secret'], game.secret);
      assert.ok(!JSON.stringify(r.body).includes(game.secret));
    }
    for (const bad of [() => api.postStarted({ telegramId: 0 }), () => api.postStarted({ telegramId: '77' }), () => api.postBlocked({ telegramId: -5, blocked: true }), () => api.getStats({ days: 0 }), () => api.getStats({ days: 91 })]) {
      assert.throws(bad, TypeError);
    }
    assert.throws(() => createServerApi({ baseUrl: game.base, secret: '' }), TypeError);
  } finally { await game.close(); }
});

test('serverApi never leaks the secret, the URL or the query in an error', async () => {
  const game = await startStubGameServer();
  const secret = 'leak-check-secret-0123456789-0123456789';
  try {
    // 1. the server rejects the secret and (a sloppy one) repeats it in the body
    game.echoSecretInErrors();
    const wrong = createServerApi({ baseUrl: game.base, secret });
    await assert.rejects(wrong.getStats({ days: 3 }), (e) => {
      assert.ok(e instanceof ServerApiError);
      assert.equal(e.status, 401);
      assert.equal(e.code, 'error', 'a body that is not a plain error code is not repeated');
      for (const part of [secret, 'days=3', game.base, '127.0.0.1']) assert.ok(!e.message.includes(part) && !JSON.stringify(e).includes(part), part);
      return true;
    });
    // 2. nobody answers
    await assert.rejects(createServerApi({ baseUrl: DEAD, secret }).postStarted({ telegramId: 5 }), (e) => {
      assert.equal(e.status, 0);
      assert.equal(e.retryable, true);
      assert.match(e.message, /^started: 0 network error \(/);
      for (const part of [secret, '127.0.0.1', ':1']) assert.ok(!e.message.includes(part), part);
      return true;
    });
    // 3. an answer that is not our API (a proxy page), and a fetch that throws a message holding the URL and the secret
    const html = createServerApi({ baseUrl: 'http://x.test', secret, fetchImpl: async () => new Response('<html>' + secret + '</html>', { status: 502 }) });
    await assert.rejects(html.postBlocked({ telegramId: 5, blocked: true }), (e) => e.status === 502 && e.code === 'error' && !e.message.includes(secret) && e.retryable === true);
    const boom = createServerApi({ baseUrl: 'http://x.test', secret, fetchImpl: async () => { throw Object.assign(new TypeError(`failed ${secret} http://x.test/internal/bot/stats?days=3`), { cause: { code: 'ECONNRESET' } }); } });
    await assert.rejects(boom.getStats({ days: 3 }), (e) => e.message === 'stats: 0 network error (ECONNRESET)');
  } finally { await game.close(); }
});

test('serverApi: statuses decide what is worth a retry, and a redirect is never followed with the secret', async () => {
  const codes = [[400, false], [401, false], [403, false], [404, false], [429, true], [500, true], [503, true]];
  for (const [status, retryable] of codes) {
    const api = createServerApi({ baseUrl: 'http://x.test', secret: 's'.repeat(32), fetchImpl: async () => new Response(JSON.stringify({ error: 'some_code' }), { status }) });
    await assert.rejects(api.postStarted({ telegramId: 5 }), (e) => e.status === status && e.code === 'some_code' && e.retryable === retryable, String(status));
  }
  let options;
  const spy = createServerApi({ baseUrl: 'http://x.test', secret: 's'.repeat(32), fetchImpl: async (_url, o) => { options = o; return new Response('{"ok":true}'); } });
  await spy.postBlocked({ telegramId: 5, blocked: false });
  assert.equal(options.redirect, 'error');
});
