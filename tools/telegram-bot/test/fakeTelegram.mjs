// A local stand-in for api.telegram.org: records every call, serves queued updates. The tests never reach the real Telegram.
// A call is JSON or, for an upload (sendAnimation, sendPhoto, editMessageMedia with a file), multipart/form-data as the Bot API takes it: the recorded call then has
// the fields in `params` (the JSON ones, `reply_markup` and `media`, parsed; `chat_id` and `message_id` as numbers) and the uploaded files in `files`.
// The fake is as strict as the parts of Telegram the bot relies on: a caption over 1024 characters, a file field an InputMedia points at (`attach://`) that is not
// there, a `file_id` it never issued and an edit without a message are refused with a 400, so a wrong call fails a test instead of passing it.
import { createServer } from 'node:http';

const CAPTION_LIMIT = 1024;

export async function startFakeTelegram({ token = '123456:TEST_TOKEN_NOT_REAL', username = 'fake_test_bot' } = {}) {
  const calls = [];
  const queue = [];
  const profile = { name: '', short_description: '', description: '', commands: [], menu: { type: 'default' } };
  const waiters = [];
  const failing = new Map(); // method -> {error: {code, description, retryAfter?}, left}: the next `left` calls of the method fail with `error`
  let nextMediaMessageId = 700; // the id of a message sent with media (sendMessage answers 1, like before)
  let nextFileId = 1;
  const issuedFileIds = new Set();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const contentType = req.headers['content-type'] ?? '';
    let params = {};
    let files;
    if (contentType.startsWith('multipart/form-data')) {
      const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
      files = {};
      for (const [key, value] of form.entries()) {
        if (typeof value === 'string') params[key] = value;
        else files[key] = { filename: value.name, type: value.type, data: Buffer.from(await value.arrayBuffer()) };
      }
      for (const key of ['reply_markup', 'media']) if (typeof params[key] === 'string') params[key] = JSON.parse(params[key]);
      for (const key of ['chat_id', 'message_id']) if (/^-?\d+$/.test(params[key] ?? '')) params[key] = Number(params[key]);
    } else params = body.length ? JSON.parse(body.toString('utf8')) : {};
    const method = req.url.split('/').pop();
    const reply = (answer) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer)); };
    const refuse = (description) => reply({ ok: false, error_code: 400, description: `Bad Request: ${description}` });
    if (!req.url.startsWith(`/bot${token}/`)) return reply({ ok: false, error_code: 401, description: 'Unauthorized' });
    calls.push({ method, params, ...(files ? { files } : {}), at: Date.now() });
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
      case 'sendAnimation': {
        if (typeof params.caption === 'string' && params.caption.length > CAPTION_LIMIT) return refuse('message caption is too long');
        if (typeof params.animation === 'string' ? !issuedFileIds.has(params.animation) : !files?.animation) return refuse('wrong file identifier/HTTP URL specified');
        const fileId = typeof params.animation === 'string' ? params.animation : `ANIMATION-${nextFileId++}`;
        issuedFileIds.add(fileId);
        return reply({ ok: true, result: { message_id: nextMediaMessageId++, animation: { file_id: fileId }, caption: params.caption } });
      }
      case 'sendPhoto': {
        if (typeof params.caption === 'string' && params.caption.length > CAPTION_LIMIT) return refuse('message caption is too long');
        if (!files?.photo) return refuse('there is no photo in the request');
        return reply({ ok: true, result: { message_id: nextMediaMessageId++, photo: [{ file_id: `PHOTO-${nextFileId++}` }], caption: params.caption } });
      }
      case 'editMessageMedia': {
        if (!Number.isSafeInteger(params.message_id) || params.chat_id === undefined) return refuse('message to edit not found');
        const attach = /^attach:\/\/(.+)$/.exec(params.media?.media ?? '')?.[1];
        if (params.media?.type !== 'photo' || !attach || !files?.[attach]) return refuse('there is no photo in the request');
        if (typeof params.media.caption === 'string' && params.media.caption.length > CAPTION_LIMIT) return refuse('message caption is too long');
        return reply({ ok: true, result: { message_id: params.message_id, photo: [{ file_id: `PHOTO-${nextFileId++}` }], caption: params.media.caption } });
      }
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

/**
 * The update Telegram sends when someone taps a callback button of a message the bot sent (`message` is that message, `from` the person). `kind` is what the tapped
 * message is: a text message (the nudge, an old prompt: `text`), the welcome animation (`animation` + `caption`), or a picture of the name step (`photo` + `caption`);
 * `shown` is the name on that picture, as its `name:<Name>` button carries it (the keyboard comes back in `message.reply_markup`).
 */
export const callbackQuery = (id, data, { from = { id: 77, username: 'alice' }, chatId = 77, chatType = 'private', messageId = 500, queryId = `q${id}`, kind = 'text', shown = null } = {}) => {
  const message = { message_id: messageId, chat: { id: chatId, type: chatType }, date: 1700000000 };
  if (kind === 'text') message.text = 'nudge';
  else {
    message.caption = 'caption';
    if (kind === 'animation') message.animation = { file_id: 'ANIMATION-1' };
    else message.photo = [{ file_id: 'PHOTO-1' }];
  }
  if (shown !== null) message.reply_markup = { inline_keyboard: [[{ text: 'Use', callback_data: `name:${shown}` }], [{ text: 'Random', callback_data: 'random' }]] };
  return { update_id: id, callback_query: { id: queryId, from, chat_instance: 'ci', data, message } };
};
