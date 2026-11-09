// The owner's two tools (probe.mjs, stats.mjs) and the configuration they share. Nothing here reaches a real Telegram or a real game
// server, and no test reads the real bot token or secret: every token / secret is injected or set in the child's environment.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBotToken, loadInternalSecret, NO_SECRET_HELP, NO_TOKEN_HELP, originOf, serverUrl } from '../config.mjs';
import { PROBE_TEXT, run as probe } from '../probe.mjs';
import { formatStats, run as stats, StatsShapeError } from '../stats.mjs';
import { startFakeTelegram } from './fakeTelegram.mjs';
import { sampleStats, startStubGameServer } from './stubGameServer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DEAD = 'http://127.0.0.1:1';
const FAKE_FOUND = (token) => () => ({ token, source: 'test' });

/** Collects what a tool prints. */
function capture() {
  const out = [];
  const err = [];
  return { out, err, io: { out: (s) => out.push(s), err: (s) => err.push(s) } };
}
/** A fetch that must never be called. */
function fetchSpy() {
  const spy = async () => { spy.calls++; throw new Error('the network was touched'); };
  spy.calls = 0;
  return spy;
}
/** Runs a script of this folder as its own process (async, so an in-process fake server keeps answering). */
function runScript(script, args, env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [resolve(here, '..', script), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => done({ status, stdout, stderr }));
  });
}

// ---- probe.mjs ----

test('probe dry run: offline, no token read, says so, exit 0', async () => {
  const { out, err, io } = capture();
  const spy = fetchSpy();
  let tokenReads = 0;
  const code = await probe(['123456'], { ...io, env: {}, fetchImpl: spy, loadToken: () => { tokenReads++; return null; } });
  assert.equal(code, 0);
  assert.equal(spy.calls, 0);
  assert.equal(tokenReads, 0);
  assert.deepEqual(err, []);
  assert.match(out[0], /^DRY RUN: offline, nothing is sent to Telegram, no token is read\./);
  assert.ok(out.join('\n').includes('123456') && out.join('\n').includes(PROBE_TEXT));
  assert.match(out.join('\n'), /--send/);
});

test('probe refuses a missing, non-numeric or non-positive id, and anything else on the command line, before any network or token', async () => {
  for (const argv of [[], ['abc'], ['0'], ['-5'], ['1.5'], ['007'], ['1e3'], [' 5'], ['12345678901234567'], ['1', '2'], ['5', '--bogus'], ['--send'], ['@alice', '--send']]) {
    const { out, err, io } = capture();
    const spy = fetchSpy();
    let tokenReads = 0;
    const code = await probe(argv, { ...io, env: {}, fetchImpl: spy, loadToken: () => { tokenReads++; return null; } });
    assert.equal(code, 2, JSON.stringify(argv));
    assert.equal(spy.calls + tokenReads, 0, JSON.stringify(argv));
    assert.deepEqual(out, [], JSON.stringify(argv));
    assert.match(err[0], /^usage: /);
  }
});

test('probe --send against the fake Telegram: one plain message without buttons, prints exactly "ok"', async () => {
  const fake = await startFakeTelegram();
  try {
    const { out, err, io } = capture();
    const code = await probe(['77', '--send'], { ...io, env: { TELEGRAM_API_BASE: fake.base }, loadToken: FAKE_FOUND(fake.token) });
    assert.equal(code, 0);
    assert.deepEqual(out, ['ok']);
    assert.deepEqual(err, []);
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].method, 'sendMessage');
    assert.deepEqual(fake.calls[0].params, { chat_id: 77, text: PROBE_TEXT }, 'a number, the fixed text, no buttons, no parse mode');
    assert.ok(/^[^\n<>]+$/.test(PROBE_TEXT) && /[А-Яа-я]/.test(PROBE_TEXT), 'one plain Russian line');
  } finally { await fake.close(); }
});

test('probe --send prints "error <code> <description>" for what Telegram refuses, never the token or the URL', async () => {
  const fake = await startFakeTelegram();
  try {
    fake.failSendWith({ code: 403, description: "Forbidden: bot can't initiate conversation with a user" });
    const { out, err, io } = capture();
    const code = await probe(['77', '--send'], { ...io, env: { TELEGRAM_API_BASE: fake.base }, loadToken: FAKE_FOUND(fake.token) });
    assert.equal(code, 1);
    assert.deepEqual(out, ["error 403 Forbidden: bot can't initiate conversation with a user"]);
    assert.deepEqual(err, []);
    // nobody answers: a code and a word, still no token and no URL
    const dead = capture();
    assert.equal(await probe(['77', '--send'], { ...dead.io, env: { TELEGRAM_API_BASE: DEAD }, loadToken: FAKE_FOUND(fake.token) }), 1);
    assert.match(dead.out[0], /^error 0 network error \(/);
    for (const text of [...out, ...dead.out, ...dead.err]) assert.ok(!text.includes(fake.token) && !text.includes('127.0.0.1'), text);
  } finally { await fake.close(); }
});

test('probe --send without a token says how to set one and sends nothing', async () => {
  const { out, err, io } = capture();
  const spy = fetchSpy();
  assert.equal(await probe(['77', '--send'], { ...io, env: {}, fetchImpl: spy, loadToken: () => null }), 1);
  assert.equal(spy.calls, 0);
  assert.deepEqual(out, []);
  assert.deepEqual(err, [NO_TOKEN_HELP]);
});

test('probe.mjs as a program: the dry run needs no token and no network; --send reads the token from the environment', async () => {
  const dry = await runScript('probe.mjs', ['424242'], { Telegram__BotToken: '', WEBRPG_TELEGRAM_BOT_TOKEN: '', TELEGRAM_API_BASE: DEAD });
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout.split('\n')[0], /^DRY RUN: offline, nothing is sent/);
  const fake = await startFakeTelegram();
  try {
    const sent = await runScript('probe.mjs', ['424242', '--send'], { Telegram__BotToken: fake.token, TELEGRAM_API_BASE: fake.base });
    assert.equal(sent.status, 0, sent.stdout + sent.stderr);
    assert.equal(sent.stdout, 'ok\n');
    assert.equal(fake.calls[0].params.chat_id, 424242);
    const bad = await runScript('probe.mjs', ['nope'], { Telegram__BotToken: fake.token });
    assert.equal(bad.status, 2);
  } finally { await fake.close(); }
});

// ---- stats.mjs ----

const secretOf = (game) => () => ({ secret: game.secret, source: 'test' });

test('stats prints the table: one row per day, a legend and the "now" line', async () => {
  const game = await startStubGameServer();
  try {
    const { out, err, io } = capture();
    const code = await stats(['--days', '7'], { ...io, env: { WEBRPG_SERVER_URL: game.base }, loadSecret: secretOf(game) });
    assert.equal(code, 0, err.join('\n'));
    assert.deepEqual(err, []);
    assert.equal(game.requests.length, 1);
    assert.equal(game.requests[0].query, '?days=7');
    assert.equal(game.requests[0].headers['x-bot-secret'], game.secret);
    const lines = out.join('\n').split('\n');
    assert.match(lines[0], /^Bot stats, generated 2026-11-06T10:00:00Z/);
    const cells = (prefix) => lines.find((l) => l.startsWith(prefix)).trim().split(/\s+/);
    assert.deepEqual(cells('date'), ['date', 'logins', 'no-write', 'cohort', 'reach', 'still', '+allow', '+start', 'blocked']);
    assert.deepEqual(cells('2026-11-04'), ['2026-11-04', '40', '25', '12', '4', '8', '2', '1', '0']);
    assert.deepEqual(cells('2026-11-05'), ['2026-11-05', '128', '90', '31', '7', '24', '6', '3', '2']);
    assert.equal(lines.find((l) => l.startsWith('date')).length, lines.find((l) => l.startsWith('2026-11-05')).length, 'the columns line up');
    assert.ok(lines.some((l) => /^still\s+of that cohort, still not reachable/.test(l)));
    assert.ok(lines.includes('now: 120 contacts, 45 reachable (30 by allow, 15 by Start), 75 not reachable, 3 blocked, 1 muted'));
    assert.ok(!out.join('\n').includes(game.secret));
  } finally { await game.close(); }
});

test('stats --json prints the server JSON as is; --server beats WEBRPG_SERVER_URL; the default is 14 days', async () => {
  const game = await startStubGameServer();
  try {
    const { out, io } = capture();
    const code = await stats(['--json', '--server', game.base], { ...io, env: { WEBRPG_SERVER_URL: DEAD }, loadSecret: secretOf(game) });
    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(out.join('\n')), sampleStats);
    assert.equal(game.requests[0].query, '?days=14');
  } finally { await game.close(); }
});

test('stats explains 503, 401 and an unreachable server in plain words, without the secret', async () => {
  const game = await startStubGameServer();
  try {
    game.failNext(503);
    const notConfigured = capture();
    assert.equal(await stats([], { ...notConfigured.io, env: { WEBRPG_SERVER_URL: game.base }, loadSecret: secretOf(game) }), 1);
    assert.match(notConfigured.err[0], /503.*no Bot:InternalSecret.*32/);

    const wrong = capture();
    const wrongSecret = 'wrong-secret-9876543210-9876543210-xx';
    assert.equal(await stats([], { ...wrong.io, env: { WEBRPG_SERVER_URL: game.base }, loadSecret: () => ({ secret: wrongSecret, source: 'test' }) }), 1);
    assert.match(wrong.err[0], /rejected the secret \(401\)/);

    const down = capture();
    assert.equal(await stats(['--server', 'http://user:pw@127.0.0.1:1/x?y=1'], { ...down.io, env: {}, loadSecret: secretOf(game) }), 1);
    assert.match(down.err[0], /did not answer.*network error/);

    for (const lines of [notConfigured, wrong, down]) {
      assert.deepEqual(lines.out, []);
      const text = lines.err.join('\n');
      for (const part of [game.secret, wrongSecret, 'pw', 'y=1']) assert.ok(!text.includes(part), part);
    }
    assert.match(down.err[0], /http:\/\/127\.0\.0\.1:1 /, 'only the origin of the address is printed');
  } finally { await game.close(); }
});

test('stats refuses bad arguments and a missing secret before any request', async () => {
  const game = await startStubGameServer();
  try {
    for (const argv of [['--days', '0'], ['--days', '91'], ['--days', 'x'], ['--days'], ['--days', '1.5'], ['--server'], ['--server', 'ftp://x'], ['--server', 'localhost:5000'], ['--bogus'], ['7']]) {
      const { out, err, io } = capture();
      assert.equal(await stats(argv, { ...io, env: { WEBRPG_SERVER_URL: game.base }, loadSecret: secretOf(game) }), 2, JSON.stringify(argv));
      assert.deepEqual(out, []);
      assert.match(err[0], /^usage: /);
    }
    const none = capture();
    assert.equal(await stats([], { ...none.io, env: { WEBRPG_SERVER_URL: game.base }, loadSecret: () => null }), 1);
    assert.deepEqual(none.err, [NO_SECRET_HELP]);
    assert.equal(game.requests.length, 0);
  } finally { await game.close(); }
});

test('formatStats prints the fixture of the D4 shape and copes with a server that has no days yet', () => {
  const text = formatStats(sampleStats);
  assert.match(text, /^Bot stats, generated 2026-11-06T10:00:00Z/);
  assert.match(text, /^2026-11-05\s+128\s+90\s+31\s+7\s+24\s+6\s+3\s+2$/m);
  assert.match(text, /now: 120 contacts, 45 reachable \(30 by allow, 15 by Start\), 75 not reachable, 3 blocked, 1 muted$/);
  assert.match(formatStats({ ...sampleStats, days: [] }), /now: 120 contacts/);
});

test('formatStats refuses a missing or non-numeric field instead of printing it as 0', async () => {
  const without = (path, value) => {
    const copy = structuredClone(sampleStats);
    const keys = path.split('.');
    const last = keys.pop();
    const holder = keys.reduce((o, k) => o[k], copy);
    if (value === undefined) delete holder[last]; else holder[last] = value;
    return copy;
  };
  for (const [path, value] of [['generatedAtUtc'], ['now'], ['now.muted'], ['now.reachableByAllow', '30'], ['days'], ['days.1.logins'], ['days.1.cohortStillNot', null], ['days.0.date']]) {
    assert.throws(() => formatStats(without(path, value)), (e) => e instanceof StatsShapeError && /^unexpected stats shape: /.test(e.message), path);
  }
  assert.throws(() => formatStats(null), StatsShapeError);
  // and the program says so in plain words, with exit code 1, instead of a table of zeros
  const game = await startStubGameServer({ stats: without('now.blocked') });
  try {
    const { out, err, io } = capture();
    assert.equal(await stats([], { ...io, env: { WEBRPG_SERVER_URL: game.base }, loadSecret: secretOf(game) }), 1);
    assert.deepEqual(out, []);
    assert.match(err[0], /unexpected stats shape: now\.blocked/);
  } finally { await game.close(); }
});

test('stats.mjs as a program: the secret from the environment, --json against the stub', async () => {
  const game = await startStubGameServer();
  try {
    const r = await runScript('stats.mjs', ['--json', '--days', '2'], { Bot__InternalSecret: game.secret, WEBRPG_SERVER_URL: game.base });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), sampleStats);
    assert.equal(game.requests[0].query, '?days=2');
    const bad = await runScript('stats.mjs', ['--days', 'zero'], { Bot__InternalSecret: game.secret, WEBRPG_SERVER_URL: game.base });
    assert.equal(bad.status, 2);
  } finally { await game.close(); }
});

// ---- config.mjs ----

test('loadInternalSecret reads Bot__InternalSecret first, then user-secrets Bot:InternalSecret, and reports only the source', () => {
  assert.deepEqual(loadInternalSecret({ env: { Bot__InternalSecret: ' abc ' } }), { secret: 'abc', source: 'environment Bot__InternalSecret' });
  const both = () => ({ status: 0, stdout: 'Telegram:BotToken = 1:tok\r\nBot:Username = some_bot\r\nBot:InternalSecret = s3cret\r\n' });
  assert.deepEqual(loadInternalSecret({ env: {}, spawn: both }), { secret: 's3cret', source: 'dotnet user-secrets (server/src)' });
  assert.deepEqual(loadBotToken({ env: {}, spawn: both }), { token: '1:tok', source: 'dotnet user-secrets (server/src)' }, 'the two secrets are not mixed up');
  assert.equal(loadInternalSecret({ env: {}, spawn: () => ({ status: 0, stdout: 'Telegram:BotToken = 1:tok\r\n' }) }), null);
  assert.equal(loadInternalSecret({ env: {}, spawn: () => ({ status: 1, stdout: '' }) }), null);
  assert.equal(loadInternalSecret({ env: { Telegram__BotToken: '1:tok' }, spawn: () => ({ status: 1, stdout: '' }) }), null);
});

test('serverUrl defaults to the local server and originOf prints no credentials, path or query', () => {
  assert.equal(serverUrl({}), 'http://localhost:5000');
  assert.equal(serverUrl({ WEBRPG_SERVER_URL: 'http://server:5000' }), 'http://server:5000');
  assert.equal(originOf('http://user:pw@server:5000/a/b?x=1'), 'http://server:5000');
  assert.equal(originOf('not a url'), '(not a valid URL)');
});
