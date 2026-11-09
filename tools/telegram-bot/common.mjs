// The small helpers that bot.mjs, engagement.mjs and serverApi.mjs share (kept out of bot.mjs so the modules do not import each other).

/** A Telegram or message id as the game server takes it: a safe integer above zero. */
export const isPositiveId = (v) => Number.isSafeInteger(v) && v > 0;

/** "/start@MyBot payload" -> {command: 'start', args: 'payload'}; null when it is not a command or is addressed to another bot. */
export function parseCommand(text, botUsername) {
  const m = /^\/([A-Za-z0-9_]{1,32})(?:@(\w+))?(?:\s+([\s\S]*))?$/.exec(text ?? '');
  if (!m) return null;
  if (m[2] && botUsername && m[2].toLowerCase() !== botUsername.toLowerCase()) return null;
  return { command: m[1].toLowerCase(), args: (m[3] ?? '').trim() };
}

/** A string that says something (Telegram's `first_name`, `username`), otherwise null. */
export const nonEmptyString = (v) => (typeof v === 'string' && v !== '' ? v : null);

/**
 * The text of a message that a human sent to the bot in a private chat, or null: a group or channel, a bot, a message without text or without
 * positive ids. In a private chat the chat id is the person's id.
 * @returns {{text: string, telegramId: number, username: string | null, firstName: string | null, chatId: number} | null}
 */
export function privateText(update) {
  const msg = update?.message;
  if (!msg || msg.chat?.type !== 'private' || typeof msg.text !== 'string' || msg.from?.is_bot || !isPositiveId(msg.from?.id) || !isPositiveId(msg.chat.id)) return null;
  return { text: msg.text, telegramId: msg.from.id, username: msg.from.username ?? null, firstName: nonEmptyString(msg.from.first_name), chatId: msg.chat.id };
}

/**
 * The command in a message that a human sent to the bot in a private chat, or null: everything `privateText` refuses, text that is not a command,
 * a command addressed to another bot.
 * @returns {{command: string, args: string, telegramId: number, username: string | null, chatId: number} | null}
 */
export function privateCommand(update, botUsername) {
  const msg = privateText(update);
  const cmd = msg && parseCommand(msg.text, botUsername);
  return cmd && { ...cmd, telegramId: msg.telegramId, username: msg.username, chatId: msg.chatId };
}

/** Waits `ms`, or less when `signal` aborts (it never rejects). */
export const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/**
 * Tasks that run one after another per key (one person's taps, one person's reports), different keys side by side. A task that throws or rejects goes
 * to `onError` and never blocks the next one of its key. The queue forgets a key once its last task is done.
 * @returns {{run: (key: unknown, task: () => unknown) => Promise<void>, idle: () => Promise<void>, readonly pending: number}}
 *   `run` resolves when that task is done (never rejects); `idle` when every task queued so far is done; `pending` is the number of tasks not done yet.
 */
export function createKeyedQueue({ onError = () => {} } = {}) {
  const tails = new Map(); // key -> the last queued task of that key
  let pending = 0;
  return {
    run(key, task) {
      pending++;
      const next = (tails.get(key) ?? Promise.resolve())
        .then(task)
        .catch(onError)
        .finally(() => { pending--; if (tails.get(key) === next) tails.delete(key); });
      tails.set(key, next);
      return next;
    },
    idle: () => Promise.all([...tails.values()]).then(() => {}),
    get pending() { return pending; },
  };
}
