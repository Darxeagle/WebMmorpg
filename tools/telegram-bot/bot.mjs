// The bot service: answers /start, /play and /help in private chats, each with the Play button that opens the Mini App, and /notify (turns the bot's
// messages about the hero back on). Long polling (getUpdates): needs no public address, so it runs on the dev PC or in a container alike. Run ONE
// instance per token. It also tells the game server what only the bot can see (a Start, a block / unblock), see serverApi.mjs and DECISIONS D7, and
// sends the messages the server says are due (the nudge: engagement.mjs and DECISIONS D10) and runs the name choice of "create for me" (a tapped or
// typed hero name, DECISIONS N1..N4).
//
//   node tools/telegram-bot/bot.mjs        (token: dotnet user-secrets or Telegram__BotToken, texts: WEBRPG_BOT_TEXTS,
//                                           game server: WEBRPG_SERVER_URL + Bot__InternalSecret / user-secrets Bot:InternalSecret,
//                                           engagement data folder: WEBRPG_ENGAGEMENT_DATA)
//
// Every text comes from texts.json (the commands) or the engagement data (messages.json) by field; nothing is worded here.
import { pathToFileURL } from 'node:url';
import { createKeyedQueue, isPositiveId, parseCommand, privateCommand, sleep } from './common.mjs';
import { apiBase, engagementDataDir, loadBotToken, loadInternalSecret, miniAppUrl, NO_TOKEN_HELP, originOf, serverUrl, textsPath } from './config.mjs';
import { createEngagement } from './engagement.mjs';
import { loadEngagementData, validateEngagementData } from './engagementData.mjs';
import { createServerApi, ServerApiError } from './serverApi.mjs';
import { createApi, TelegramError } from './telegram.mjs';
import { HANDLED_COMMANDS, loadTexts, validateTexts } from './texts.mjs';

export { parseCommand };

const playMarkup = (texts, url) => ({ inline_keyboard: [[{ text: texts.playButton, web_app: { url } }]] });

/**
 * The reply to one update, or null when the bot stays silent. Pure: no network.
 * web_app buttons work only in private chats, so groups get nothing.
 * @returns {{method: string, params: object} | null}
 */
export function respond(update, { texts, url, botUsername }) {
  const msg = update.message;
  if (!msg || msg.chat?.type !== 'private' || typeof msg.text !== 'string') return null;
  const cmd = parseCommand(msg.text, botUsername);
  if (!cmd) return null;
  const base = { chat_id: msg.chat.id, link_preview_options: { is_disabled: true } };
  switch (cmd.command) {
    case 'start':
      return { method: 'sendMessage', params: { ...base, text: texts.welcome, parse_mode: 'HTML', reply_markup: playMarkup(texts, url) } };
    case 'play': {
      // The text of the message is the command's own description from the command list.
      const text = texts.commands.find((c) => c.command === 'play')?.description ?? texts.playButton;
      return { method: 'sendMessage', params: { ...base, text, reply_markup: playMarkup(texts, url) } };
    }
    case 'help':
      return { method: 'sendMessage', params: { ...base, text: texts.help, parse_mode: 'HTML', reply_markup: playMarkup(texts, url) } };
    default:
      return null;
  }
}

/**
 * What the game server should hear about one update, or null. Pure: no network. A Start (any private command message: /start with or without a
 * payload, /play, /help, /notify: a message the person sent opens the chat, DECISIONS D10) and a block / unblock (`my_chat_member`: `kicked` /
 * `member`; in a private chat the chat id is the person's id).
 * @returns {{kind: 'started', telegramId: number, username: string | null} | {kind: 'blocked', telegramId: number, blocked: boolean} | null}
 */
export function reportFor(update, { botUsername } = {}) {
  if (update.message) {
    const cmd = privateCommand(update, botUsername);
    return cmd && HANDLED_COMMANDS.includes(cmd.command) ? { kind: 'started', telegramId: cmd.telegramId, username: cmd.username } : null;
  }
  const change = update.my_chat_member;
  if (change?.chat?.type === 'private' && isPositiveId(change.chat.id)) {
    const status = change.new_chat_member?.status;
    if (status === 'kicked' || status === 'member') return { kind: 'blocked', telegramId: change.chat.id, blocked: status === 'kicked' };
  }
  return null;
}

/** Pauses before the 2nd, 3rd and 4th attempt to reach the game server (a publish restarts it, which takes about a minute). */
export const REPORT_RETRY_DELAYS_MS = [2000, 10000, 60000];

/** The server call each kind of report makes: a Start, a block / unblock (D4) and the outcome of one due message (`sent`, D10). */
const REPORT_CALLS = {
  started: (serverApi, report) => serverApi.postStarted(report),
  blocked: (serverApi, report) => serverApi.postBlocked(report),
  sent: (serverApi, report) => serverApi.postSent(report),
};

/**
 * Reports to the game server in the background: `report()` returns at once, so a slow or dead server never delays a reply and a
 * failure never breaks the update loop. An attempt that fails for a reason that may pass (no answer, 429, 5xx) is retried after the
 * next pause; when the attempts are used up, ONE log line says so. The queue lives in memory only (a restart forgets what is pending).
 * Reports about the same person go one after another, so a block is never overtaken by the Start before it.
 * Without a server API (no secret configured) nothing is sent and ONE log line says so.
 */
export function createReporter({ serverApi, log = console.log, signal, delaysMs = REPORT_RETRY_DELAYS_MS, maxPending = 500 }) {
  const queue = createKeyedQueue({ onError: (e) => log(`report failed: ${e.message}`) }); // key = telegramId
  let warnedFull = false;
  if (!serverApi) log('no Bot__InternalSecret: Start and block events are not reported to the game server, and no engagement messages are sent');

  async function deliver(report) {
    let error;
    let attempts = 0;
    if (signal?.aborted) return;
    for (let i = 0; i <= delaysMs.length; i++) {
      if (i) {
        await sleep(delaysMs[i - 1], signal);
        if (signal?.aborted) return;
      }
      attempts++;
      try {
        await REPORT_CALLS[report.kind](serverApi, report);
        log(`${report.kind} -> game server`);
        return;
      } catch (e) {
        error = e;
        if (e instanceof ServerApiError && !e.retryable) break;
      }
    }
    log(`${report.kind} not reported to the game server after ${attempts} attempt(s): ${error.message}`);
  }

  return {
    report(report) {
      if (!serverApi) return;
      if (queue.pending >= maxPending) {
        if (!warnedFull) { warnedFull = true; log(`game server reports are piling up (${maxPending} waiting): dropping new ones until it answers again`); }
        return;
      }
      queue.run(report.telegramId, () => deliver(report));
    },
    /** Resolves when every queued report is delivered or given up. */
    idle: queue.idle,
  };
}

/**
 * Polls until `signal` aborts. Throws on a rejected token (401). `serverApi` (serverApi.mjs) is optional: without it Starts and blocks are not reported
 * and nothing engagement-related happens. `engagement` is `{data}` with the validated engagement data (engagementData.mjs; without it no due message is
 * polled and no tap, typed name or /notify is acted on, the command replies still work), plus the knobs of `createEngagement` that the tests turn (`sleep`, `now`, `sendGapMs`).
 */
export async function runBot({ api, texts, url, log = console.log, signal, pollSeconds = 30, serverApi, retryDelaysMs, engagement: engagementOptions = {} }) {
  const me = await api.call('getMe');
  log(`bot @${me.username} is up; Play opens ${url}`);
  const reporter = createReporter({ serverApi, log, signal, delaysMs: retryDelaysMs });
  const engagement = createEngagement({ api, serverApi, reporter, url, log, signal, ...engagementOptions });
  engagement.start(); // the poll loop of due messages: runs beside this one, never rejects, ends with `signal`
  let offset = 0;
  let failures = 0;
  while (!signal?.aborted) {
    let updates;
    try {
      updates = await api.call('getUpdates', { offset, timeout: pollSeconds, allowed_updates: ['message', 'my_chat_member', 'callback_query'] }, { timeoutMs: (pollSeconds + 15) * 1000 });
      failures = 0;
    } catch (e) {
      if (signal?.aborted) break;
      if (e instanceof TelegramError && e.code === 401) throw e;
      failures++;
      if (e instanceof TelegramError && e.code === 409) log('getUpdates conflict (409): another instance polls with this token, or a webhook is set. Retrying in 10 s.');
      else log(`getUpdates failed: ${e.message}`);
      await sleep(e.retryAfter ? e.retryAfter * 1000 : Math.min(1000 * 2 ** failures, e.code === 409 ? 10000 : 30000), signal);
      continue;
    }
    for (const update of updates) {
      offset = update.update_id + 1;
      try {
        const report = reportFor(update, { botUsername: me.username });
        if (report) reporter.report(report); // first, and not awaited: the reply below never waits for the game server
        const reply = respond(update, { texts, url, botUsername: me.username });
        if (reply) {
          log(`${update.message.text.split(/\s/)[0]} -> ${reply.method}`);
          await api.call(reply.method, reply.params);
        }
        await engagement.handleUpdate(update, { botUsername: me.username }); // a tap, a typed name or /notify: answered here, the work runs in the background
      } catch (e) {
        log(`update ${update.update_id} failed: ${e.message}`);
      }
    }
  }
}

/**
 * The engagement data folder, loaded and checked (engagementData.mjs). A missing, unreadable or invalid folder is ONE log line and `null`: the bot
 * then sends no engagement message and acts on no tap or typed name, but its command replies keep working.
 * @returns {{messages: object, rules: object, names: object} | null}
 */
export function loadEngagement({ dir = engagementDataDir(), log = console.log } = {}) {
  try {
    const data = loadEngagementData(dir);
    const { errors } = validateEngagementData(data);
    if (errors.length) {
      log(`engagement data in ${dir} is not valid (${errors.length} error(s), the first: ${errors[0]}): no engagement messages will be sent`);
      return null;
    }
    return data;
  } catch (e) {
    log(`engagement data not loaded (${e.message}): no engagement messages will be sent`);
    return null;
  }
}

async function main() {
  const texts = loadTexts(textsPath());
  const { errors } = validateTexts(texts);
  if (errors.length) {
    console.error(`texts.json is not valid, refusing to start:\n  ${errors.join('\n  ')}`);
    process.exit(1);
  }
  const found = loadBotToken();
  if (!found) {
    console.error(NO_TOKEN_HELP);
    process.exit(1);
  }
  const secret = loadInternalSecret();
  const serverApi = secret && createServerApi({ baseUrl: serverUrl(), secret: secret.secret });
  console.log(`token from ${found.source}; texts from ${textsPath()}; ${serverApi ? `game server ${originOf(serverUrl())} (secret from ${secret.source})` : 'no game server secret'}`);
  const data = loadEngagement();
  if (data) console.log(`engagement data from ${engagementDataDir()}`);
  const api = createApi({ token: found.token, base: apiBase() });
  // A stop request ends the process at once: the only loss is that the last batch of updates is delivered again on the next start.
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  try {
    await runBot({ api, texts, url: miniAppUrl(), serverApi, engagement: { data } });
  } catch (e) {
    console.error(e instanceof TelegramError && e.code === 401 ? 'Telegram rejected the bot token (401).' : `bot stopped: ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
