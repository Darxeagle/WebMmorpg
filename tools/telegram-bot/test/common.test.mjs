// The helpers that bot.mjs, engagement.mjs and serverApi.mjs share (common.mjs): the per-person queue, the id check and the "private human command
// message" guard. Offline; no Telegram, no server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportFor } from '../bot.mjs';
import { createKeyedQueue, isPositiveId, parseCommand, privateCommand } from '../common.mjs';
import { actionFor } from '../engagement.mjs';
import { myChatMember, privateMessage } from './fakeTelegram.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const gate = () => { let open; const promise = new Promise((r) => { open = r; }); return { promise, open }; };

test('isPositiveId accepts safe integers above zero and nothing else', () => {
  for (const ok of [1, 77, 777000111, Number.MAX_SAFE_INTEGER]) assert.equal(isPositiveId(ok), true, String(ok));
  for (const bad of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '77', null, undefined, true, [], {}]) assert.equal(isPositiveId(bad), false, String(bad));
});

test('createKeyedQueue: one key runs one task after another, different keys run side by side, and the queue forgets a key when it is done', async () => {
  const queue = createKeyedQueue();
  const order = [];
  const first = gate();
  const a1 = queue.run('a', async () => { order.push('a1 start'); await first.promise; order.push('a1 end'); });
  const a2 = queue.run('a', async () => { order.push('a2 start'); });
  const b1 = queue.run('b', async () => { order.push('b1'); });
  await b1;
  assert.deepEqual(order, ['a1 start', 'b1'], 'b is not held up by a; a2 waits for a1');
  assert.equal(queue.pending, 2);
  first.open();
  await Promise.all([a1, a2]);
  assert.deepEqual(order, ['a1 start', 'b1', 'a1 end', 'a2 start']);
  assert.equal(queue.pending, 0);
  await queue.idle();

  // A key that is done starts fresh: the next task runs at once, not behind a stale tail.
  const done = [];
  await queue.run('a', () => done.push(1));
  await queue.run('a', () => done.push(2));
  assert.deepEqual(done, [1, 2]);
});

test('createKeyedQueue: a task that throws or rejects goes to onError, never blocks the next task of its key, and never rejects run() or idle()', async () => {
  const errors = [];
  const queue = createKeyedQueue({ onError: (e) => errors.push(e.message) });
  const ran = [];
  const slow = gate();
  queue.run(1, async () => { await slow.promise; throw new Error('late'); });
  queue.run(1, () => { throw new Error('sync'); });
  queue.run(1, () => { ran.push('third'); });
  queue.run(2, () => Promise.reject(new Error('other key')));
  slow.open();
  await queue.idle();
  assert.deepEqual(ran, ['third']);
  assert.deepEqual(errors.sort(), ['late', 'other key', 'sync']);
  assert.equal(queue.pending, 0);
  assert.equal(await createKeyedQueue().run('k', () => { throw new Error('nobody listens'); }), undefined, 'the default onError swallows');
});

test('createKeyedQueue: pending counts the tasks not done yet, and idle() waits for them', async () => {
  const queue = createKeyedQueue();
  const hold = gate();
  for (let i = 0; i < 3; i++) queue.run(i % 2, () => hold.promise);
  assert.equal(queue.pending, 3);
  let idle = false;
  const waiting = queue.idle().then(() => { idle = true; });
  await nap(20);
  assert.equal(idle, false);
  hold.open();
  await waiting;
  assert.equal(queue.pending, 0);
});

test('privateCommand: a command a human sent in a private chat, with the person, the chat and the command; everything else is null', () => {
  assert.deepEqual(privateCommand(privateMessage(1, '/notify now', 'private', { id: 77, username: 'alice' }), 'b'), { command: 'notify', args: 'now', telegramId: 77, username: 'alice', chatId: 77 });
  assert.deepEqual(privateCommand(privateMessage(2, '/Start@B', 'private', { id: 78 }), 'b'), { command: 'start', args: '', telegramId: 78, username: null, chatId: 77 });
  assert.equal(privateCommand(privateMessage(3, '/start')).command, 'start', 'no bot name known: a plain command is ours');
  for (const none of [
    privateMessage(4, '/start', 'supergroup'), privateMessage(5, '/start', 'channel'), privateMessage(6, '/start', 'private', { id: 5, is_bot: true }),
    privateMessage(7, '/start@other_bot'), privateMessage(8, 'start'), privateMessage(9, 'hello /start'), privateMessage(10, '/start', 'private', { id: 0 }),
    privateMessage(11, '/start', 'private', { id: -5 }), privateMessage(12, '/start', 'private', {}),
    { update_id: 14, message: { chat: { id: 77, type: 'private' }, from: { id: 77 } } }, // no text (a photo, a sticker)
    { update_id: 15, message: { chat: { id: 0, type: 'private' }, from: { id: 77 }, text: '/start' } }, // no chat id
    myChatMember(16, 'kicked'), { update_id: 17 }, null, undefined,
  ]) assert.equal(privateCommand(none, 'b'), null, JSON.stringify(none));
  assert.equal(parseCommand('/start@other_bot', 'b'), null, 'parseCommand still decides whose command it is');
});

test('reportFor (a Start) and actionFor (/notify) judge a message by the same guard: what one refuses the other refuses, what one accepts is a private command', () => {
  const ctx = { botUsername: 'b' };
  const messages = [
    privateMessage(1, '/notify'), privateMessage(2, '/notify', 'supergroup'), privateMessage(3, '/notify', 'private', { id: 5, is_bot: true }), privateMessage(4, '/notify@other_bot'),
    privateMessage(5, '/notify', 'private', { id: 0 }), privateMessage(6, 'notify'), privateMessage(7, '/notify', 'private', {}), { update_id: 8, message: { chat: { id: 77, type: 'private' }, from: { id: 77 } } },
  ];
  for (const m of messages) {
    const guard = privateCommand(m, ctx.botUsername);
    assert.equal(reportFor(m, ctx) !== null, guard !== null, `reportFor: ${JSON.stringify(m)}`);
    assert.equal(actionFor(m, ctx)?.type === 'command', guard !== null, `actionFor: ${JSON.stringify(m)}`); // a plain text ('notify') is a `typed` action since round 4, never a command
  }
  assert.deepEqual(reportFor(messages[0], ctx), { kind: 'started', telegramId: 77, username: null });
  assert.deepEqual(actionFor(messages[0], ctx), { type: 'command', command: 'notify', telegramId: 77, username: null, chatId: 77 });
});
