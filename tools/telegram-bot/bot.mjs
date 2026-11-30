// The bot service: answers /start, /play and /help in private chats, each with the Play button that opens the Mini App, and /notify (turns the bot's
// messages about the hero back on). Long polling (getUpdates): needs no public address, so it runs on the dev PC or in a container alike. Run ONE
// instance per token. It also tells the game server what only the bot can see (a Start, a block / unblock), see serverApi.mjs and DECISIONS D7, and
// sends the messages the server says are due (the nudge: engagement.mjs and DECISIONS D10) and runs the name choice of "create for me" (a tapped or
// typed hero name, DECISIONS N1..N4; its picture: namePicture.mjs).
//
// /start is ONE animation message (start.<lang>.gif, the real client's name window with a blinking caret) whose caption is the welcome text, with the Play button and,
// when the game server answers `canCreate` to the Start report within START_ASK_MS, the `create` button. No animation (no file, a Telegram error) = the text message.
// The language of that message (and of the name step, engagement.mjs) is picked per update from Telegram's `language_code` (language.mjs): the picture and its caption
// are always in one language.
//
//   node tools/telegram-bot/bot.mjs        (token: dotnet user-secrets or Telegram__BotToken, texts: WEBRPG_BOT_TEXTS,
//                                           game server: WEBRPG_SERVER_URL + Bot__InternalSecret / user-secrets Bot:InternalSecret,
//                                           engagement data folder: WEBRPG_ENGAGEMENT_DATA)
//
// Every text comes from texts.json (the commands) or the engagement data (messages.json) by field; nothing is worded here.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { basename } from 'node:path';
import { createKeyedQueue, isPositiveId, parseCommand, privateCommand, sleep } from './common.mjs';
import { apiBase, DEFAULT_NAME_WINDOW_DIR, engagementDataDir, loadBotToken, loadInternalSecret, miniAppUrl, NO_TOKEN_HELP, originOf, serverUrl, startGifPath, textsOverlayPath, textsPath } from './config.mjs';
import { CAPTION_LIMIT, createEngagement } from './engagement.mjs';
import { loadEngagementData, validateEngagementData, validateTranslations } from './engagementData.mjs';
import { BASE_LANGUAGE, hasWelcomeText, LANGUAGES, languageChain, languageOf, textsFor } from './language.mjs';
import { loadNamePictures } from './namePicture.mjs';
import { createServerApi, ServerApiError } from './serverApi.mjs';
import { createApi, TelegramError } from './telegram.mjs';
import { HANDLED_COMMANDS, loadTexts, loadTextsOverlay, validateTexts, validateTextsOverlay } from './texts.mjs';

export { parseCommand };

const playMarkup = (texts, url) => ({ inline_keyboard: [[{ text: texts.playButton, web_app: { url } }]] });
/** The welcome keyboard: the Play button and, when `createLabel` is given, the `create` button below it (the tap opens the name step, engagement.mjs). */
const welcomeMarkup = (texts, url, createLabel) => {
  const markup = playMarkup(texts, url);
  if (createLabel) markup.inline_keyboard.push([{ text: createLabel, callback_data: 'create' }]);
  return markup;
};

/**
 * The welcome text that matches the keyboard it travels with: `welcome` when the keyboard has the `create` button (it may talk about that button), and for the
 * Play-only keyboard `welcomePlayOnly` (optional; absent or blank means `welcome` again, so a pack without it works as before).
 */
const welcomeText = (texts, createLabel) => {
  if (createLabel) return texts.welcome;
  return typeof texts.welcomePlayOnly === 'string' && texts.welcomePlayOnly.trim() !== '' ? texts.welcomePlayOnly : texts.welcome;
};

/** How long /start waits for the game server's answer (its `canCreate`) before the welcome goes out without the `create` button. */
export const START_ASK_MS = 2000;

/**
 * The reply to one update, or null when the bot stays silent. Pure: no network.
 * web_app buttons work only in private chats, so groups get nothing. `createLabel` (the label of the `create` button, or null) is for /start only: the welcome
 * carries the button when the game server said this person can create a hero (and the text is `welcome`; without the button it is `welcomePlayOnly` when the pack
 * has one). The reply to /start is the TEXT message (`welcome: true`): runBot sends it as the
 * caption of the animation when it can, and as this text message when it cannot.
 * @returns {{method: string, params: object, welcome?: true} | null}
 */
export function respond(update, { texts, url, botUsername, createLabel = null }) {
  const msg = update.message;
  if (!msg || msg.chat?.type !== 'private' || typeof msg.text !== 'string') return null;
  const cmd = parseCommand(msg.text, botUsername);
  if (!cmd) return null;
  const base = { chat_id: msg.chat.id, link_preview_options: { is_disabled: true } };
  switch (cmd.command) {
    case 'start':
      return { method: 'sendMessage', params: { ...base, text: welcomeText(texts, createLabel), parse_mode: 'HTML', reply_markup: welcomeMarkup(texts, url, createLabel) }, welcome: true };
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
 * Which language the welcome goes out in, and with which animation. The picture and its caption must be in one language, so a language counts only when it has BOTH
 * its animation and its own caption for this keyboard (`hasCreate`: `welcome`; else `welcomePlayOnly` or `welcome`); the person's own language is tried first, then the
 * other one (a missing Russian animation gives the English one with the English caption). When no language is complete the welcome is the plain text message in the
 * person's language, key by key (`gif` is null). Pure.
 * @param {{userLang: string, hasCreate: boolean, texts: object, translations?: object, gifs?: Record<string, string|null>}} o `gifs`: language -> path of its animation
 * @returns {{lang: string, gif: string | null}}
 */
export function chooseWelcome({ userLang, hasCreate, texts, translations = {}, gifs = {} }) {
  for (const lang of languageChain(userLang)) {
    const own = lang === BASE_LANGUAGE ? texts : translations?.[lang];
    if (gifs?.[lang] && hasWelcomeText(own, hasCreate)) return { lang, gif: gifs[lang] };
  }
  return { lang: userLang, gif: null };
}

/**
 * Sends the welcome (the reply of `respond` to /start) as ONE animation message: the GIF `gifPath` with the welcome as its HTML caption and the same keyboard. When
 * that cannot be done (no file, a caption over Telegram's 1024 characters, a Telegram error) the reply goes out as it is, the text message of before. The first upload
 * of each file keeps its `file_id` (one per file: the English and the Russian animation are two files), which later welcomes send instead of uploading the file again
 * (what the Bot API recommends); an id Telegram refuses is dropped and the file is uploaded again. Without `gifPath` it only sends the text message. Throws only when the
 * text message itself fails.
 */
export function createWelcomeSender({ api, log = console.log, readGif = readFile }) {
  const fileIds = new Map(); // gif path -> the file_id Telegram gave it
  async function sendAnimation(gifPath, { chat_id, text, reply_markup }) {
    const params = { chat_id, caption: text, parse_mode: 'HTML', reply_markup };
    if (fileIds.has(gifPath)) {
      try {
        await api.call('sendAnimation', { ...params, animation: fileIds.get(gifPath) });
        return true;
      } catch (e) {
        log(`sendAnimation by file_id failed (${e.message}): uploading the file again`);
        fileIds.delete(gifPath);
      }
    }
    try {
      const data = await readGif(gifPath);
      const sent = await api.call('sendAnimation', params, { files: { animation: { data, filename: basename(gifPath), type: 'image/gif' } } });
      if (typeof sent?.animation?.file_id === 'string' && sent.animation.file_id !== '') fileIds.set(gifPath, sent.animation.file_id);
      return true;
    } catch (e) {
      log(`welcome animation not sent (${e.code ?? e.message}): sending the text message`);
      return false;
    }
  }
  return {
    /** @param {{method: string, params: object}} reply the text reply of `respond` @param {string | null} gifPath the animation to carry it, or none @returns {Promise<'sendAnimation' | 'sendMessage'>} the method that went out */
    async send(reply, gifPath = null) {
      if (gifPath && reply.params.text.length <= CAPTION_LIMIT && await sendAnimation(gifPath, reply.params)) return 'sendAnimation';
      await api.call(reply.method, reply.params);
      return 'sendMessage';
    },
  };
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

  /** `tried` is the error of an attempt already made (askStarted's direct one): it counts as the first attempt, and the retries go on from the second. */
  async function deliver(report, tried = null) {
    let error = tried;
    let attempts = tried ? 1 : 0;
    if (signal?.aborted) return;
    for (let i = tried ? 1 : 0; i <= delaysMs.length; i++) {
      if (tried && i === 1 && tried instanceof ServerApiError && !tried.retryable) break;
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

  function report(r, tried = null) {
    if (!serverApi) return;
    if (queue.pending >= maxPending) {
      if (!warnedFull) { warnedFull = true; log(`game server reports are piling up (${maxPending} waiting): dropping new ones until it answers again`); }
      return;
    }
    queue.run(r.telegramId, () => deliver(r, tried));
  }

  return {
    report,
    /**
     * The Start of a person whose welcome waits for the server's answer: ONE direct attempt with a short timeout, and the answer comes back (the welcome offers the `create`
     * button only when it says `canCreate`). A failure (no answer in time, an error status, a wrong secret) is null and the report goes into the background queue with its
     * retries like any other, so the Start is not lost. Without a server API: null.
     * @returns {Promise<{reachable?: boolean, firstStart?: boolean, canCreate?: boolean} | null>}
     */
    async askStarted(r, { timeoutMs = START_ASK_MS } = {}) {
      if (!serverApi) return null;
      try {
        const answer = await serverApi.postStarted(r, { timeoutMs });
        log('started -> game server');
        return answer;
      } catch (e) {
        log(`started: the welcome goes without the create button (${e.message})`);
        report(r, e); // the failed attempt counts as the first; a failure that may pass is retried like any other report
        return null;
      }
    },
    /** Resolves when every queued report is delivered or given up. */
    idle: queue.idle,
  };
}

/**
 * Polls until `signal` aborts. Throws on a rejected token (401). `serverApi` (serverApi.mjs) is optional: without it Starts and blocks are not reported
 * and nothing engagement-related happens. `engagement` is `{data}` with the validated engagement data (engagementData.mjs; without it no due message is
 * polled and no tap, typed name or /notify is acted on, the command replies still work), plus the knobs of `createEngagement` that the tests turn (`sleep`, `now`,
 * `sendGapMs`) and its `namePictures` (the renderers of namePicture.mjs by language; without any the name step is text only). `startGifs` is language -> the path of the
 * animation the welcome carries (none: the welcome is the text message); `translations` is language -> the overlay of `texts` (texts.en.json); the overlays of the
 * engagement data ride in `engagement.data.translations`. `startAskMs` is how long /start waits for the server's `canCreate`.
 */
export async function runBot({ api, texts, url, log = console.log, signal, pollSeconds = 30, serverApi, retryDelaysMs, engagement: engagementOptions = {}, startGifs = {}, translations = {}, startAskMs = START_ASK_MS }) {
  const me = await api.call('getMe');
  log(`bot @${me.username} is up; Play opens ${url}`);
  const reporter = createReporter({ serverApi, log, signal, delaysMs: retryDelaysMs });
  const engagement = createEngagement({ api, serverApi, reporter, url, log, signal, ...engagementOptions });
  const welcome = createWelcomeSender({ api, log });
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
        let hasCreate = false;
        const isStart = Boolean(report) && privateCommand(update, me.username)?.command === 'start';
        if (isStart) {
          // The welcome waits (at most startAskMs) for the server's answer: only a person the server lets create a hero gets the `create` button. No answer = no button.
          const answer = await reporter.askStarted(report, { timeoutMs: startAskMs });
          hasCreate = answer?.canCreate === true && engagement.createButtonLabel() !== null;
        } else if (report) reporter.report(report); // not awaited: the reply below never waits for the game server
        // Only the welcome is localized: the language of its picture and caption is chosen together; /play and /help stay Russian.
        const plan = isStart ? chooseWelcome({ userLang: languageOf(update.message.from), hasCreate, texts, translations, gifs: startGifs }) : null;
        const reply = respond(update, { texts: plan ? textsFor(texts, translations, plan.lang) : texts, url, botUsername: me.username, createLabel: hasCreate ? engagement.createButtonLabel(plan.lang) : null });
        if (reply) {
          const command = update.message.text.split(/\s/)[0];
          if (reply.welcome) log(`${command} -> ${await welcome.send(reply, plan.gif)}`);
          else {
            log(`${command} -> ${reply.method}`);
            await api.call(reply.method, reply.params);
          }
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
  let loaded;
  try {
    loaded = loadEngagementData(dir);
  } catch (e) {
    log(`engagement data not loaded (${e.message}): no engagement messages will be sent`);
    return null;
  }
  // The Russian files decide whether the engagement runs; an English overlay that is wrong is only left out (its players get the Russian texts), never the whole engagement.
  const { translations, ...data } = loaded;
  const { errors } = validateEngagementData(data);
  if (errors.length) {
    log(`engagement data in ${dir} is not valid (${errors.length} error(s), the first: ${errors[0]}): no engagement messages will be sent`);
    return null;
  }
  if (translations) {
    const checked = validateTranslations({ messages: data.messages, translations });
    if (checked.errors.length) log(`the translations of the engagement data are not valid (${checked.errors.length} error(s), the first: ${checked.errors[0]}): left out, the texts stay Russian`);
    else data.translations = translations;
  }
  return data;
}

/**
 * The overlays of the texts pack by language (`texts.en.json` next to the pack): each one that exists and is valid. A missing file is one log line (that language gets the
 * Russian texts and, as the picture must match the caption, the Russian welcome); an invalid one is left out with its first error.
 * @returns {Record<string, object>}
 */
export function loadTranslations({ texts, log = console.log, env = process.env } = {}) {
  const base = texts ?? loadTexts(textsPath(env));
  const translations = {};
  for (const lang of LANGUAGES) {
    if (lang === BASE_LANGUAGE) continue;
    const path = textsOverlayPath(lang, env);
    try {
      const overlay = loadTextsOverlay(path);
      if (overlay === null) { log(`no ${path}: ${lang} players get the Russian welcome`); continue; }
      const { errors } = validateTextsOverlay(overlay, base, lang);
      if (errors.length) { log(`${path} is not valid (${errors.length} error(s), the first: ${errors[0]}): left out, ${lang} players get the Russian welcome`); continue; }
      translations[lang] = overlay;
    } catch (e) {
      log(`${path} not loaded (${e.message}): ${lang} players get the Russian welcome`);
    }
  }
  return translations;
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
  if (data) console.log(`engagement data from ${engagementDataDir()}${data.translations ? ` (+ ${Object.keys(data.translations).join(', ')})` : ''}`);
  const translations = loadTranslations({ texts });
  // The pictures are an extra: without them the welcome is the text message and the name step is the text prompt, so a missing file or package only costs a log line.
  // A language without its picture borrows the other language's (with that language's captions, see chooseWelcome and engagement.mjs).
  const startGifs = {};
  for (const lang of LANGUAGES) {
    if (existsSync(startGifPath(lang))) startGifs[lang] = startGifPath(lang);
    else console.log(`no ${startGifPath(lang)}: the ${lang} welcome borrows the other language's animation or is the text message`);
  }
  if (Object.keys(startGifs).length) console.log(`welcome animations: ${Object.keys(startGifs).join(', ')}`);
  const namePictures = await loadNamePictures({ log: (line) => console.log(line) });
  console.log(Object.keys(namePictures).length ? `name pictures (${Object.keys(namePictures).join(', ')}) from ${DEFAULT_NAME_WINDOW_DIR}` : 'name pictures off: the name step is the text prompt');
  const api = createApi({ token: found.token, base: apiBase() });
  // A stop request ends the process at once: the only loss is that the last batch of updates is delivered again on the next start.
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  try {
    await runBot({ api, texts, url: miniAppUrl(), serverApi, engagement: { data, namePictures }, startGifs, translations });
  } catch (e) {
    console.error(e instanceof TelegramError && e.code === 401 ? 'Telegram rejected the bot token (401).' : `bot stopped: ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
