// The messages of the bot engagement build (DECISIONS D10, D11, N1..N4): the bot asks the game server which messages are due (the nudge and, from round 3, the
// story and the event messages), renders and sends them, answers the taps on their buttons and the /notify command, and reports every result back. The
// server owns who is due, the caps, the slot values and which text list of a kind applies (`group`); this module only renders (text, keyboard) and
// sends. Every word comes from the data folder (messages.json) by kind and group; nothing is worded here, so a new kind needs no code.
//
// "Create for me" (round 4) lets the player pick the hero's name: a `create` tap asks the server for names; a tapped name or a name typed while that chat is
// waiting for one goes to the server, which alone decides validity and uniqueness. The name step is a PICTURE of the client's name window with the first proposed
// name typed in (namePicture.mjs): its caption holds the name in bold, its two buttons are `name:<Name>` (use it) and `random` (another name: the same message is
// edited). Without a picture (no renderer, a failed draw or send) the step falls back to the text message of round 4, one button per proposed name.
// The only state the bot keeps is the wait for a typed name (in memory, NAME_WAIT_MS).
//
// Pure parts (no network, unit-tested): renderMessage / renderReply / renderNameChoice / renderNameStep, buildKeyboard, enterUrl, actionFor, clampPollSeconds, backoffSeconds.
// Effectful part: createEngagement (the poll loop, the send queue, the taps, the name wait), wired into runBot (bot.mjs).
import { createKeyedQueue, isPositiveId, nonEmptyString, privateCommand, privateText, sleep as defaultSleep } from './common.mjs';
import { EXTRA_GROUPS, NAME_KINDS, SLOT_REGISTRY, SLOT_RE } from './engagementData.mjs';
import { dataFor, hasOwnKind, languageChain, languageOf } from './language.mjs';
import { TelegramError } from './telegram.mjs';

/** The poll interval the server asks for is clamped to this range (a broken server must neither hammer nor silence the bot). */
export const POLL_MIN_SECONDS = 15;
export const POLL_MAX_SECONDS = 600;
export const DEFAULT_POLL_SECONDS = 60;
/**
 * How many due messages one poll asks for (the server allows 1..50). The server reserves a message BEFORE handing it out and never hands it out
 * again, so every message in a batch that cannot be sent (a Telegram outage) is lost: keep the batch small, and poll again at once after a full one.
 */
export const DUE_LIMIT = 3;
/** Pause between two due messages: Telegram allows about one message per second to one chat and 30 per second overall; bulk sends stay well below. */
export const SEND_GAP_MS = 1100;
/** A 429 is waited out and the send tried again, at most this many tries in all; one wait is at most MAX_RETRY_AFTER_SECONDS. */
export const SEND_TRIES = 3;
export const MAX_RETRY_AFTER_SECONDS = 60;
/** How long a chat waits for a typed name after the bot offered names (N4); a text typed after that is ignored like any other text. */
export const NAME_WAIT_MS = 10 * 60 * 1000;
/** At most this many chats wait for a name at once (N4: a few thousand); past it the longest waiting chat is dropped. */
export const NAME_WAIT_MAX_CHATS = 5000;
/** A typed name goes to the server trimmed and cut to this many characters: anything longer is invalid for the server anyway (N4). */
export const NAME_TEXT_LIMIT = 64;
const TELEGRAM_TEXT_LIMIT = 4096;

/** The buttons a due message may carry: `create` is a callback button, `enter` opens the Mini App. */
export const DUE_BUTTONS = ['create', 'enter'];
/** Buttons a due list may still name but the bot does not draw any more: the mute button is gone (a `mute` in the list is skipped, the message goes on without it). */
export const SKIPPED_BUTTONS = ['mute'];
/**
 * The callback_data values the bot understands. `mute` and `unmute` are the taps of buttons on OLD messages and of nothing new (the /notify command does the same as
 * `unmute`); `random` is the button of the name step. A name button is `name:<Name>`, see below.
 */
export const TAP_ACTIONS = ['create', 'random', 'mute', 'unmute'];
/** `callback_data` of a name button: this prefix + the name. Telegram allows 64 bytes; a tap is read back as 1..NAME_TAP_MAX non-space characters (never the name rule). */
export const NAME_TAP_PREFIX = 'name:';
const NAME_TAP_MAX = 48;
const NAME_TAP_RE = new RegExp(`^${NAME_TAP_PREFIX}(\\S{1,${NAME_TAP_MAX}})$`);
const CALLBACK_DATA_BYTES = 64;
const MAX_NAME_BUTTONS = 3;
/** Telegram's limit of a media caption (the text of a message with a picture), counted here on the HTML source: the strict reading. */
export const CAPTION_LIMIT = 1024;
/** The keys of a tapped message that make it a message with media (a picture or an animation) rather than a text message; the text of a text message is `text`. */
const MEDIA_KEYS = ['animation', 'photo', 'video', 'document'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const refuse = (reason) => ({ ok: false, reason });

/** @returns {number} seconds to wait before the next poll, from the server's `pollAfterSeconds`; anything that is not a number counts as the default. */
export function clampPollSeconds(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_POLL_SECONDS;
  return Math.min(POLL_MAX_SECONDS, Math.max(POLL_MIN_SECONDS, Math.ceil(value)));
}

/** @returns {number} seconds to wait after the `failures`-th failed poll in a row: 15, 30, 60, ... up to 600. */
export const backoffSeconds = (failures) => Math.min(POLL_MAX_SECONDS, POLL_MIN_SECONDS * 2 ** Math.max(0, failures - 1));

/** The three characters Telegram's HTML mode treats as markup. */
export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The Mini App url with `enter=1`: the client then enters the game directly when the account has exactly one character (D10). */
export function enterUrl(url) {
  const u = new URL(url);
  u.searchParams.set('enter', '1');
  return u.toString();
}

/** Fills the `{slot}` placeholders of one text; a value is HTML-escaped. A placeholder the registry does not know, or without a value, refuses the whole text. */
function fillSlots(template, slots) {
  const bad = [];
  const text = template.replace(SLOT_RE, (_, name) => {
    if (!SLOT_REGISTRY.includes(name)) { bad.push(`unknown slot {${name}}`); return ''; }
    const value = isObj(slots) && Object.hasOwn(slots, name) ? slots[name] : undefined;
    if (!((typeof value === 'string' && value !== '') || (typeof value === 'number' && Number.isFinite(value)))) { bad.push(`no value for slot {${name}}`); return ''; }
    return escapeHtml(value);
  });
  return bad.length ? refuse([...new Set(bad)].join(', ')) : { ok: true, text };
}

/** The text lists a kind may carry (D8, D11): `texts` is the default, `story` also has `liveTexts` and `idleTexts`. */
const TEXT_GROUPS = ['texts', ...new Set(Object.values(EXTRA_GROUPS).flat())];

/**
 * The text of one message kind: `texts[variant % texts.length]` of the list `group` names (`texts`, `liveTexts`, `idleTexts`; D11), with the slots filled
 * and escaped. A group the bot does not know, or none, means `texts`; so does a kind that has no such group. A group that is there but empty is refused.
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function renderText({ data, kind, variant, slots, group }) {
  const entry = kind === 'buttons' ? undefined : data?.messages?.[kind];
  const wanted = TEXT_GROUPS.includes(group) ? group : 'texts';
  const used = entry?.[wanted] === undefined ? 'texts' : wanted;
  const texts = entry?.[used];
  if (!Array.isArray(texts) || texts.length === 0) return refuse(`no texts for kind "${kind}"${used === 'texts' ? '' : ` (group ${used})`}`);
  if (!Number.isSafeInteger(variant) || variant < 0) return refuse('bad variant');
  const template = texts[variant % texts.length];
  if (typeof template !== 'string') return refuse(`text ${variant % texts.length} of kind "${kind}" is not a string`);
  const filled = fillSlots(template, slots);
  if (filled.ok && filled.text.length > TELEGRAM_TEXT_LIMIT) return refuse(`the text is ${filled.text.length} characters, Telegram allows ${TELEGRAM_TEXT_LIMIT}`);
  return filled;
}

/**
 * The inline keyboard for button names, one button per row: `create` is a callback button, `enter` is a web_app button to the Mini App; `mute` is skipped (the
 * button is gone, an old list may still name it). A name the bot does not know, or one without a label in messages.json, refuses the whole message: a wrong
 * keyboard is worse than a lost nudge.
 * @returns {{ok: true, rows: object[][]} | {ok: false, reason: string}}
 */
export function buildKeyboard(names, { data, url }) {
  if (!Array.isArray(names)) return refuse('buttons is not a list');
  const rows = [];
  for (const name of names) {
    if (SKIPPED_BUTTONS.includes(name)) continue;
    const label = data?.messages?.buttons?.[name];
    if (!DUE_BUTTONS.includes(name) || typeof label !== 'string' || label === '') return refuse(`unknown button "${String(name).slice(0, 32)}"`);
    if (name === 'enter') {
      let target;
      try { target = enterUrl(url); } catch { return refuse('the Mini App url is not a valid url'); }
      rows.push([{ text: label, web_app: { url: target } }]);
    } else rows.push([{ text: label, callback_data: name }]);
  }
  return { ok: true, rows };
}

const messageParams = (chatId, text, rows) => ({
  chat_id: chatId,
  text,
  parse_mode: 'HTML',
  link_preview_options: { is_disabled: true },
  ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
});

/**
 * One due message of the server (D10 shape) as a `sendMessage` call. Pure.
 * @param {{id?: number, telegramId: number, kind: string, variant?: number, slots?: object, group?: string, buttons?: string[]}} due
 * @returns {{ok: true, params: object} | {ok: false, reason: string}}
 */
export function renderMessage(due, { data, url }) {
  if (!isObj(due)) return refuse('not an object');
  if (!isPositiveId(due.telegramId)) return refuse('bad telegramId');
  if (typeof due.kind !== 'string') return refuse('bad kind');
  const text = renderText({ data, kind: due.kind, variant: Number.isSafeInteger(due.variant) && due.variant >= 0 ? due.variant : due.telegramId, slots: due.slots, group: due.group });
  if (!text.ok) return text;
  const keyboard = buildKeyboard(due.buttons ?? [], { data, url });
  if (!keyboard.ok) return keyboard;
  return { ok: true, params: messageParams(due.telegramId, text.text, keyboard.rows) };
}

/**
 * The reply to a tap or to /notify: a text of `kind` (variant = the person's id, like the nudge), optionally with the `enter` button. Pure.
 * @returns {{ok: true, params: object} | {ok: false, reason: string}}
 */
export function renderReply({ data, url, kind, chatId, telegramId, slots = {}, enter = false }) {
  const text = renderText({ data, kind, variant: telegramId, slots });
  if (!text.ok) return text;
  const keyboard = buildKeyboard(enter ? ['enter'] : [], { data, url });
  if (!keyboard.ok) return keyboard;
  return { ok: true, params: messageParams(chatId, text.text, keyboard.rows) };
}

/**
 * The message that offers names (N1): the text of `kind` (one of NAME_KINDS, no slots, variant = the person's id) and one button per name, the label
 * and the `name:<Name>` callback_data being the name. Pure. A wrong keyboard is worse than a failed create, so anything that cannot be a keyboard the bot
 * reads back is refused: not 1..3 names, a name that is not a non-empty string, one over Telegram's 64 bytes of callback_data with the prefix, or one that
 * a tap cannot be parsed back from (a space, more than 48 characters). The name RULE is never checked here: that is the server's.
 * @returns {{ok: true, params: object} | {ok: false, reason: string}}
 */
export function renderNameChoice({ data, kind, chatId, telegramId, names }) {
  if (!NAME_KINDS.includes(kind)) return refuse('not a name message kind');
  if (!Array.isArray(names) || names.length < 1 || names.length > MAX_NAME_BUTTONS) return refuse(`names is not a list of 1..${MAX_NAME_BUTTONS}`);
  const rows = [];
  for (const [i, name] of names.entries()) {
    const problem = nameButtonProblem(name);
    if (problem) return refuse(`name ${i + 1} ${problem}`);
    rows.push([{ text: name, callback_data: `${NAME_TAP_PREFIX}${name}` }]);
  }
  const text = renderText({ data, kind, variant: telegramId, slots: {} });
  if (!text.ok) return text;
  return { ok: true, params: messageParams(chatId, text.text, rows) };
}

/** Why `name` cannot ride in a `name:<Name>` button (the end of "name 2 ..."), or null: not a non-empty string, over Telegram's 64 bytes of callback_data, or not readable back from a tap. */
function nameButtonProblem(name) {
  if (typeof name !== 'string' || name === '') return 'is not a non-empty string';
  const callbackData = `${NAME_TAP_PREFIX}${name}`;
  if (Buffer.byteLength(callbackData) > CALLBACK_DATA_BYTES) return `does not fit ${CALLBACK_DATA_BYTES} bytes of callback_data`;
  if (!NAME_TAP_RE.test(callbackData)) return 'cannot be read back from a tap';
  return null;
}

/**
 * The text and the keyboard of the name step (the picture message): the caption is the text of `kind` (one of NAME_KINDS, no slots, variant = the person's id), an
 * empty line, and the name in bold, HTML-escaped, always; the keyboard is `useName` (callback `name:<Name>`, the tap that makes the hero) and `random`, one per row.
 * Pure. Refused: a name a name button cannot carry (see renderNameChoice), a missing label of either button, a caption over Telegram's 1024 characters.
 * @returns {{ok: true, caption: string, rows: object[][]} | {ok: false, reason: string}}
 */
export function renderNameStep({ data, kind, telegramId, name }) {
  if (!NAME_KINDS.includes(kind)) return refuse('not a name message kind');
  const problem = nameButtonProblem(name);
  if (problem) return refuse(`the name ${problem}`);
  const { useName, random } = data?.messages?.buttons ?? {};
  if (typeof useName !== 'string' || useName === '' || typeof random !== 'string' || random === '') return refuse('messages.json has no label for the buttons useName and random');
  const text = renderText({ data, kind, variant: telegramId, slots: {} });
  if (!text.ok) return text;
  const caption = `${text.text}\n\n<b>${escapeHtml(name)}</b>`;
  if (caption.length > CAPTION_LIMIT) return refuse(`the caption is ${caption.length} characters, Telegram allows ${CAPTION_LIMIT} for a picture`);
  return { ok: true, caption, rows: [[{ text: useName, callback_data: `${NAME_TAP_PREFIX}${name}` }], [{ text: random, callback_data: 'random' }]] };
}

/** The name a `name:<Name>` button carries, or null for any other data. Structure only: 1..48 non-space characters, whatever they are. */
const nameOfTap = (data) => (typeof data === 'string' ? NAME_TAP_RE.exec(data)?.[1] ?? null : null);

/** The name shown on a tapped name-step message: the one its own `name:<Name>` button carries (the keyboard comes back in the callback query), or null. */
function shownNameOf(message) {
  const rows = message?.reply_markup?.inline_keyboard;
  if (!Array.isArray(rows)) return null;
  for (const row of rows) {
    for (const button of Array.isArray(row) ? row : []) {
      const name = nameOfTap(button?.callback_data);
      if (name !== null) return name;
    }
  }
  return null;
}

/**
 * What one update asks of the engagement, or null. Pure.
 *  - a `callback_query` (every one is answered by the caller; `action` is null when its data is not ours or it did not come from a private chat;
 *    `action: 'name'` is a name button and carries `name`, exactly as the button has it; `media` says the tapped message is a picture / animation message (it can
 *    be edited into the name step) and not a text message; `shownName` is the name its keyboard shows, which `random` must not offer again);
 *  - a private command message of a person (`command`: /start, /help, /notify, ...; one kind for all, `command` is the lowercase name without the slash);
 *  - a private plain text message from a person that is not a command (`typed`): whether it is a name is decided by the caller (is that chat waiting?).
 * `firstName` is Telegram's `first_name` of the person, or null. A tap and a typed text carry `language` ('ru' or 'en', from the `language_code` of `from`, language.mjs):
 * the language of the name step and of the answers that end it.
 * @returns {{type: 'tap', queryId: string, action: 'create'|'random'|'mute'|'unmute'|'name'|null, name?: string, telegramId: number, username: string|null, firstName: string|null, language: string, chatId: number, messageId: number|null, media: boolean, shownName: string|null}
 *         | {type: 'typed', text: string, telegramId: number, firstName: string|null, username: string|null, language: string, chatId: number}
 *         | {type: 'command', command: string, telegramId: number, username: string|null, chatId: number} | null}
 */
export function actionFor(update, { botUsername } = {}) {
  const cq = update?.callback_query;
  if (cq) {
    if (typeof cq.id !== 'string' || cq.id === '') return null;
    const fromOk = !cq.from?.is_bot && isPositiveId(cq.from?.id);
    const chat = cq.message?.chat;
    const privateChat = chat === undefined || (chat?.type === 'private' && isPositiveId(chat.id));
    const ours = fromOk && privateChat;
    const name = ours ? nameOfTap(cq.data) : null;
    const action = ours && TAP_ACTIONS.includes(cq.data) ? cq.data : name === null ? null : 'name';
    return {
      type: 'tap',
      queryId: cq.id,
      action,
      ...(action === 'name' ? { name } : {}),
      telegramId: fromOk ? cq.from.id : 0,
      username: cq.from?.username ?? null,
      firstName: nonEmptyString(cq.from?.first_name),
      language: languageOf(cq.from),
      chatId: chat?.id ?? cq.from?.id ?? 0,
      messageId: Number.isSafeInteger(cq.message?.message_id) ? cq.message.message_id : null,
      media: isObj(cq.message) && typeof cq.message.text !== 'string' && MEDIA_KEYS.some((key) => cq.message[key] !== undefined),
      shownName: shownNameOf(cq.message),
    };
  }
  const cmd = privateCommand(update, botUsername);
  if (cmd) return { type: 'command', command: cmd.command, telegramId: cmd.telegramId, username: cmd.username, chatId: cmd.chatId };
  // Anything else that starts with a slash is a command to Telegram too (one for another bot, or none the bot knows): never a name.
  const msg = privateText(update);
  if (msg && msg.text.trim() !== '' && !msg.text.trimStart().startsWith('/')) {
    return { type: 'typed', text: msg.text, telegramId: msg.telegramId, firstName: msg.firstName, username: msg.username, language: languageOf(update.message.from), chatId: msg.chatId };
  }
  return null;
}

/**
 * The effectful half. `data` is the validated engagement data (engagementData.mjs) and `serverApi` the client of the game server; without either the
 * engagement is off: nothing is polled, no tap or /notify is acted on (taps are still answered, so a button never spins). `reporter` is the one of bot.mjs
 * (background reports with bounded retry); the result of every due message goes through it as `{kind: 'sent', ...}`.
 * `namePictures` are the renderers of namePicture.mjs by language (`{en, ru}`, each `render(name)` resolving to a PNG): with one the name step is a picture message,
 * without any (none made, or it fails) the text prompt of round 4. The name step, the answers that end it and the label of the `create` button are in the language of
 * the person (`action.language`, `data.translations`, language.mjs); a due message (the nudge and the rest) is always the Russian one.
 * `sleep`, `now` (the clock of the name wait), `sendGapMs`, `dueLimit` and `maxWaiting` are there for the tests.
 */
export function createEngagement({
  api, serverApi, reporter, data, url, namePictures = {}, log = console.log, signal, sleep = defaultSleep, now = Date.now, sendGapMs = SEND_GAP_MS, dueLimit = DUE_LIMIT, maxWaiting = NAME_WAIT_MAX_CHATS,
}) {
  const enabled = Boolean(serverApi && data && reporter);
  /** The data in the language of the person who tapped or typed (the Russian data without a language or an overlay): only the flow's kinds and buttons differ. */
  const dataOf = (action) => dataFor(data, action.language);
  const queue = createKeyedQueue({ onError: (e) => log(`engagement action failed: ${e.message}`) }); // key = telegramId: one person's taps and texts never overlap

  // The chats that wait for a typed name (N4): telegramId -> { until, promptMessageId }. In memory only: a restart forgets it, and a text typed after that is
  // ignored like any other text. Entries are added in the order of their expiry, so the expired ones are at the front: they are dropped when a wait starts,
  // and when more than `maxWaiting` chats wait the longest waiting one goes. Read and written only inside the person's queue.
  const waiting = new Map();
  const waitOf = (telegramId) => {
    const w = waiting.get(telegramId);
    if (w && now() >= w.until) { waiting.delete(telegramId); return undefined; }
    return w;
  };
  const takeWait = (telegramId) => { const w = waitOf(telegramId); waiting.delete(telegramId); return w; };
  const startWait = (telegramId, promptMessageId) => {
    const t = now();
    waiting.delete(telegramId);
    for (const [id, w] of waiting) { if (w.until > t) break; waiting.delete(id); }
    while (waiting.size > 0 && waiting.size >= maxWaiting) waiting.delete(waiting.keys().next().value);
    waiting.set(telegramId, { until: t + NAME_WAIT_MS, promptMessageId });
  };

  const reportSent = (due, ok, errorCode) => reporter.report({ kind: 'sent', id: due.id, telegramId: due.telegramId, ok, ...(errorCode > 0 ? { errorCode } : {}) });

  /**
   * Sends one due message: a 429 is waited out (at most SEND_TRIES tries), every outcome is reported. Never throws.
   * Resolves to true when the failure looks like an outage (no answer or a 5xx), so the caller stops the batch and backs off.
   */
  async function deliver(due) {
    if (!isObj(due) || !isPositiveId(due.id)) { log('due: a message without a valid id was skipped'); return false; }
    const rendered = renderMessage(due, { data, url });
    if (!rendered.ok) {
      log(`due ${due.id}: not sent (${rendered.reason})`);
      reportSent(due, false);
      return false;
    }
    for (let attempt = 1; ; attempt++) {
      try {
        await api.call('sendMessage', rendered.params);
        log(`due ${due.id} (${due.kind}) -> sendMessage`);
        reportSent(due, true);
        return false;
      } catch (e) {
        if (signal?.aborted) return false;
        const code = e instanceof TelegramError ? e.code : 0;
        if (code === 429 && attempt < SEND_TRIES) {
          await sleep(Math.min(MAX_RETRY_AFTER_SECONDS, Number.isFinite(e.retryAfter) ? Math.max(0, e.retryAfter) : 1) * 1000, signal);
          if (signal?.aborted) return false;
          continue;
        }
        log(`due ${due.id}: send failed (${e.message})`);
        reportSent(due, false, code);
        return code === 0 || code >= 500;
      }
    }
  }

  /** The poll loop. Never rejects and never stops before `signal` aborts: a failing server only slows it down. */
  async function pollLoop() {
    if (!enabled) return;
    log('engagement on: asking the game server for due messages');
    let failures = 0;
    let lastError = '';
    while (!signal?.aborted) {
      let waitSeconds;
      try {
        const answer = await serverApi.getDue({ limit: dueLimit });
        if (!Array.isArray(answer?.messages)) throw new Error('due: the answer has no message list');
        if (failures) log('due: the game server answers again');
        failures = 0;
        lastError = '';
        waitSeconds = clampPollSeconds(answer.pollAfterSeconds);
        if (answer.messages.length) log(`due: ${answer.messages.length} message(s)`);
        let outage = false;
        for (const [i, due] of answer.messages.entries()) {
          if (signal?.aborted) break;
          if (outage) { reportSent(due, false); continue; } // Telegram is failing: the rest of the batch cannot go out either, say so instead of leaving it reserved
          if (i) await sleep(sendGapMs, signal);
          try { outage = await deliver(due); } catch (e) { log(`due: delivery failed: ${e.message}`); }
        }
        if (outage) { waitSeconds = backoffSeconds(1); log(`due: Telegram looks unreachable; next poll in ${waitSeconds} s`); }
        else if (answer.messages.length >= dueLimit) waitSeconds = 1; // a full batch: more may be waiting
      } catch (e) {
        failures++;
        waitSeconds = backoffSeconds(failures);
        if (e.message !== lastError || failures % 10 === 0) { lastError = e.message; log(`due failed (${failures} in a row): ${e.message}; next try in ${waitSeconds} s`); }
      }
      await sleep(waitSeconds * 1000, signal);
    }
  }

  const how = (action) => (action.type === 'tap' ? `tap ${action.action}` : action.type === 'typed' ? 'typed name' : `/${action.command}`);

  /** Sends a rendered message. Resolves to Telegram's answer (an object) or null when nothing went out; never throws. */
  async function sendRendered(rendered, kind, action) {
    if (!rendered.ok) { log(`${kind} not sent (${rendered.reason})`); return null; }
    try {
      const sent = await api.call('sendMessage', rendered.params);
      log(`${how(action)} -> ${kind}`);
      return isObj(sent) ? sent : {};
    } catch (e) {
      log(`${kind} not sent: ${e.message}`);
      return null;
    }
  }

  const sendReply = (kind, action, slots, enter = false) => sendRendered(renderReply({ data: dataOf(action), url, kind, chatId: action.chatId, telegramId: action.telegramId, slots, enter }), kind, action);

  /** Messages lose their buttons, so they cannot be tapped twice (an id that is not known is skipped). Errors are ignored (the message may be too old or already edited). */
  async function removeButtons(chatId, ...messageIds) {
    for (const messageId of new Set(messageIds)) {
      if (!Number.isSafeInteger(messageId)) continue;
      try { await api.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }); } catch { /* ignored */ }
    }
  }

  /** The reason of a refusal as it may be logged: only a short snake_case word, never the server's text. */
  const reasonOf = (result) => (result.ok === false && typeof result.reason === 'string' && /^[a-z_]{1,32}$/.test(result.reason) ? result.reason : 'unexpected answer');

  /** The hero is there already (the answer of name-options or create-hero): not "just made and fighting". The wait is over; the tapped message and the old prompt lose their buttons. */
  async function replyHeroExists(action, heroName) {
    const prompt = takeWait(action.telegramId);
    await sendReply('createExists', action, { hero: heroName }, true);
    await removeButtons(action.chatId, action.messageId, prompt?.promptMessageId);
  }

  /** The create failed (a refusal, a bad answer, a server that does not answer, names that cannot be a keyboard). The wait is over; the buttons of the tapped message and of the old prompt come off. */
  async function replyCreateFail(action) {
    const prompt = takeWait(action.telegramId);
    await sendReply('createFail', action, {});
    await removeButtons(action.chatId, action.messageId, prompt?.promptMessageId);
  }

  /**
   * Shows the name step as a picture (the first of `names` typed into the window, or, for `random`, the first that is not the name on the tapped message): the tapped
   * message becomes it (`editMessageMedia`) when it is a message with media (the animation of /start, an earlier name step); a text message (a nudge, an old prompt)
   * cannot, so it loses its buttons and a NEW photo message carries the step; so does a refused edit. The previous prompt of the chat loses its buttons. The chat now
   * waits for a typed name. Never throws. Resolves to true when the step is on screen, false when it is not (no picture could be made or sent: the caller falls
   * back to the text prompt).
   * The picture and its caption are in ONE language: the person's own when it has both a picture and its own caption for `kind`, else the other language's (a missing
   * Russian picture gives the English one with the English caption); with neither, no picture (the text prompt, in the person's language key by key).
   */
  async function showNameStep(action, kind, names, random) {
    const lang = languageChain(action.language).find((l) => namePictures[l] && hasOwnKind(data, l, kind));
    if (!lang) return false;
    const shown = random ? action.shownName?.toLowerCase() : undefined;
    const name = random ? names.find((n) => typeof n === 'string' && n.toLowerCase() !== shown) ?? names[0] : names[0];
    const step = renderNameStep({ data: dataFor(data, lang), kind, telegramId: action.telegramId, name });
    if (!step.ok) { log(`${kind} picture not made (${step.reason})`); return false; }
    let png;
    try {
      png = await namePictures[lang].render(name);
    } catch (e) {
      log(`name picture not made: ${e.message}`);
      return false;
    }
    const files = { photo: { data: png, filename: 'name.png', type: 'image/png' } };
    const reply_markup = { inline_keyboard: step.rows };
    let messageId = null;
    let edited = false;
    if (action.type === 'tap' && action.media && action.messageId !== null) {
      try {
        await api.call('editMessageMedia', { chat_id: action.chatId, message_id: action.messageId, media: { type: 'photo', media: 'attach://photo', caption: step.caption, parse_mode: 'HTML' }, reply_markup }, { files });
        edited = true;
        messageId = action.messageId;
        log(`${how(action)} -> ${kind} (picture, editMessageMedia)`);
      } catch (e) {
        log(`editMessageMedia refused (${e.message}): a new picture is sent instead`);
      }
    }
    if (!edited) {
      try {
        const sent = await api.call('sendPhoto', { chat_id: action.chatId, caption: step.caption, parse_mode: 'HTML', reply_markup }, { files });
        messageId = Number.isSafeInteger(sent?.message_id) ? sent.message_id : null;
        log(`${how(action)} -> ${kind} (picture, sendPhoto)`);
      } catch (e) {
        log(`${kind} picture not sent: ${e.message}`);
        return false;
      }
    }
    const previous = waitOf(action.telegramId);
    startWait(action.telegramId, messageId);
    // Buttons come off the message that is no longer the step: the previous prompt, and the tapped message when it was not turned into this one.
    await removeButtons(action.chatId, previous?.promptMessageId === messageId ? null : previous?.promptMessageId, action.type === 'tap' && !edited ? action.messageId : null);
    return true;
  }

  /**
   * Offers the player names (N1): the server proposes free ones, the bot shows the first as a picture (showNameStep) or, when that cannot be done, sends all of them as
   * buttons under the text of `kind`, and the chat waits for a typed name. The previous prompt of the chat loses its buttons (and so does a tapped name button, which is
   * one); in the text fallback a tapped nudge keeps its buttons (a second tap asks again). `random` asks without the person's name, so the names are random ones.
   * The player has a hero already: `createExists`, no wait. Anything else that is not usable names is `createFail`. A prompt that Telegram refuses changes nothing.
   */
  async function openNameChoice(action, kind) {
    const random = action.type === 'tap' && action.action === 'random';
    let result = null;
    try {
      result = await serverApi.postNameOptions({ telegramId: action.telegramId, ...(random ? {} : { firstName: action.firstName, username: action.username }) });
    } catch (e) {
      log(`name-options failed: ${e.message}`);
    }
    if (result?.ok === true && result.created === false && typeof result.heroName === 'string') return replyHeroExists(action, result.heroName);
    if (result?.ok === true && Array.isArray(result.names)) {
      if (result.names.length > 0 && await showNameStep(action, kind, result.names, random)) return;
      const prompt = renderNameChoice({ data: dataOf(action), kind, chatId: action.chatId, telegramId: action.telegramId, names: result.names });
      if (prompt.ok) {
        const sent = await sendRendered(prompt, kind, action);
        if (sent) {
          const previous = waitOf(action.telegramId);
          startWait(action.telegramId, Number.isSafeInteger(sent.message_id) ? sent.message_id : null);
          await removeButtons(action.chatId, previous?.promptMessageId, action.action === 'name' || random ? action.messageId : null);
        }
        return;
      }
      log(`${kind} not sent (${prompt.reason})`);
    } else if (result) log(`name-options refused (${reasonOf(result)})`);
    return replyCreateFail(action);
  }

  /**
   * A name arrived: a tapped name button (`via` 'button') or a typed text of a waiting chat (`via` 'typed'). The server decides: created (the confirmation with the Enter
   * button, the wait is over, the prompt loses its buttons), taken or invalid (the reason and a fresh set of names, the wait goes on), anything else is `createFail`.
   */
  async function createHero(action, name, via) {
    let result = null;
    try {
      result = await serverApi.postCreateHero({ telegramId: action.telegramId, username: action.username, name });
    } catch (e) {
      log(`create-hero failed: ${e.message}`);
    }
    if (result?.ok === true && typeof result.heroName === 'string') {
      if (result.created === false) return replyHeroExists(action, result.heroName);
      const prompt = takeWait(action.telegramId);
      await sendReply('createDone', action, { hero: result.heroName }, true);
      return removeButtons(action.chatId, action.messageId, prompt?.promptMessageId);
    }
    if (result?.ok === false && result.reason === 'name_taken') return openNameChoice(action, via === 'button' ? 'nameLost' : 'nameTaken');
    if (result?.ok === false && result.reason === 'name_invalid') return openNameChoice(action, 'nameInvalid');
    if (result) log(`create-hero refused (${reasonOf(result)})`);
    return replyCreateFail(action);
  }

  /** A text of a person: a name when, and only when, this chat is waiting for one (read inside the person's queue); anything else is ignored, silently. */
  async function typedName(action) {
    if (!waitOf(action.telegramId)) return;
    await createHero(action, Array.from(action.text.trim()).slice(0, NAME_TEXT_LIMIT).join(''), 'typed');
  }

  async function setMuted(action, muted) {
    try {
      await serverApi.postMute({ telegramId: action.telegramId, muted });
    } catch (e) {
      log(`${muted ? 'mute' : 'unmute'} failed: ${e.message}`); // no text says "failed": the buttons stay, so the person can tap again
      return;
    }
    await sendReply(muted ? 'muteDone' : 'unmuteDone', action, {});
    if (action.type === 'tap') await removeButtons(action.chatId, action.messageId);
  }

  function perform(action) {
    if (action.type === 'typed') return typedName(action);
    if (action.type === 'command') { // any command: the person is doing something else, so the wait for a name ends; only /notify has work to do (it unmutes)
      waiting.delete(action.telegramId);
      return action.command === 'notify' ? setMuted(action, false) : undefined;
    }
    if (action.action === 'create' || action.action === 'random') return openNameChoice(action, 'namePrompt'); // `random` is a create tap without the person's name
    if (action.action === 'name') return createHero(action, action.name, 'button'); // the button carries the name, so it works without a wait (after a restart, on an old prompt)
    return setMuted(action, action.action === 'mute');
  }

  /**
   * One update. A tap is answered first (always: a button must never spin), then the work runs in the background, one person at a time, so a slow
   * server never holds up the update loop and a person's taps and texts are served in the order they came. A command message (/start, /help, ...) ends
   * that person's wait for a name, in the same queue.
   */
  async function handleUpdate(update, { botUsername } = {}) {
    const action = actionFor(update, { botUsername });
    if (!action) return;
    if (action.type === 'tap') {
      try { await api.call('answerCallbackQuery', { callback_query_id: action.queryId }); } catch (e) { log(`answerCallbackQuery failed: ${e.message}`); }
      if (!action.action) return;
    }
    if (!enabled) return;
    queue.run(action.telegramId, () => perform(action));
  }

  return {
    /** Starts the poll loop (it ends when `signal` aborts); never rejects. */
    start: () => pollLoop().catch((e) => log(`engagement stopped: ${e.message}`)),
    handleUpdate,
    /**
     * The label of the `create` button in `lang` (the Russian one by default; an overlay's label, or the Russian one when it has none), or null when a tap on it would do
     * nothing (no game server, no valid data): the welcome message offers the button only then.
     * @returns {string | null}
     */
    createButtonLabel: (lang) => {
      const label = dataFor(data, lang)?.messages?.buttons?.create;
      return enabled && typeof label === 'string' && label !== '' ? label : null;
    },
    /** Resolves when every tap and text in progress is done (tests; the service itself does not wait for it). */
    idle: queue.idle,
    /** How many chats wait for a typed name right now, expired ones not yet dropped included (tests). */
    waitingCount: () => waiting.size,
  };
}
