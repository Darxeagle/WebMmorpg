// A local stand-in for api.telegram.org: records every call, serves queued updates. The tests never reach the real Telegram.
import { createServer } from 'node:http';

export async function startFakeTelegram({ token = '123456:TEST_TOKEN_NOT_REAL', username = 'fake_test_bot' } = {}) {
  const calls = [];
  const queue = [];
  const profile = { name: '', short_description: '', description: '', commands: [], menu: { type: 'default' } };
  const waiters = [];
  const failing = new Map(); // method -> {error: {code, description, retryAfter?}, left}: the next `left` calls of the method fail with `error`
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const params = raw ? JSON.parse(raw) : {};
    const method = req.url.split('/').pop();
    const reply = (body) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    if (!req.url.startsWith(`/bot${token}/`)) return reply({ ok: false, error_code: 401, description: 'Unauthorized' });
    calls.push({ method, params, at: Date.now() });
    for (const w of waiters.splice(0)) w();
    const fail = failing.get(method);
    if (fail && fail.left > 0) {
      fail.left--;
      const { code, description, retryAfter } = fail.error;
      return reply({ ok: false, error_code: code, description, ...(retryAfter === undefined ? {} : { parameters: { retry_after: retryAfter } }) });
    }
    switch (method) {
      case 'getMe': return reply({ ok: true, result: { id: 1, is_bot: true, username } });
      case 'getUpdates': {
        const deadline = Date.now() + 300; // a short "long poll"
        while (!queue.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
        return reply({ ok: true, result: queue.splice(0) });
      }
      case 'sendMessage': return reply({ ok: true, result: { message_id: 1 } });
      case 'answerCallbackQuery': return reply({ ok: true, result: true });
      case 'editMessageReplyMarkup': return reply({ ok: true, result: true });
      case 'setMyName': profile.name = params.name; return reply({ ok: true, result: true });
      case 'getMyName': return reply({ ok: true, result: { name: profile.name } });
      case 'setMyShortDescription': profile.short_description = params.short_description; return reply({ ok: true, result: true });
      case 'getMyShortDescription': return reply({ ok: true, result: { short_description: profile.short_description } });
      case 'setMyDescription': profile.description = params.description; return reply({ ok: true, result: true });
      case 'getMyDescription': return reply({ ok: true, result: { description: profile.description } });
      case 'setMyCommands': profile.commands = params.commands; return reply({ ok: true, result: true });
      case 'getMyCommands': return reply({ ok: true, result: profile.commands });
      case 'setChatMenuButton': profile.menu = params.menu_button; return reply({ ok: true, result: true });
      case 'getChatMenuButton': return reply({ ok: true, result: profile.menu });
      default: return reply({ ok: false, error_code: 404, description: 'Not Found' });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    token,
    calls,
    profile,
    push: (update) => queue.push(update),
    /** make the next `times` calls of `method` fail with this Telegram error ({code, description, retryAfter?}); null heals */
    failWith: (method, error, times = Infinity) => { if (error) failing.set(method, { error, left: times }); else failing.delete(method); },
    /** make every sendMessage fail with this Telegram error ({code, description}), or null to heal */
    failSendWith: (error, times = Infinity) => { if (error) failing.set('sendMessage', { error, left: times }); else failing.delete('sendMessage'); },
    /** resolves once `count` calls of `method` were made */
    async waitFor(method, count = 1) {
      while (calls.filter((c) => c.method === method).length < count) await new Promise((r) => waiters.push(r));
    },
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

export const privateMessage = (id, text, chatType = 'private', from = { id: 77 }) => ({ update_id: id, message: { message_id: id, chat: { id: 77, type: chatType }, from, text } });

/** The update Telegram sends when the person blocks (`kicked`) or unblocks (`member`) the bot; `chatType` 'supergroup' etc. for a group. */
export const myChatMember = (id, status, chatType = 'private', chatId = 77) => ({
  update_id: id,
  my_chat_member: {
    chat: { id: chatId, type: chatType },
    from: { id: chatId },
    date: 1700000000,
    old_chat_member: { status: status === 'kicked' ? 'member' : 'kicked', user: { id: 1, is_bot: true } },
    new_chat_member: { status, user: { id: 1, is_bot: true } },
  },
});

/** The update Telegram sends when someone taps a callback button of a message the bot sent (`message` is that message, `from` the person). */
export const callbackQuery = (id, data, { from = { id: 77, username: 'alice' }, chatId = 77, chatType = 'private', messageId = 500, queryId = `q${id}` } = {}) => ({
  update_id: id,
  callback_query: { id: queryId, from, chat_instance: 'ci', data, message: { message_id: messageId, chat: { id: chatId, type: chatType }, date: 1700000000, text: 'nudge' } },
});
