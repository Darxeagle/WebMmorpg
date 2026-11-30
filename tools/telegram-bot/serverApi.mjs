// The bot's side of the internal API of the game server (/internal/bot, DECISIONS D4 and D10): what only the bot can see goes to the server,
// the due messages and the owner's stats come back. The secret travels in the X-Bot-Secret header; no error text built here includes it, the URL or the query.
import { isPositiveId, nonEmptyString } from './common.mjs';
import { DEFAULT_SERVER_URL } from './config.mjs';
import { networkReason } from './netError.mjs';

export class ServerApiError extends Error {
  /** @param {string} operation e.g. "started"; @param {number} status HTTP status, 0 = no answer; @param {string} code the server's error code or a local one */
  constructor(operation, status, code) {
    super(`${operation}: ${status} ${code}`);
    this.name = 'ServerApiError';
    this.operation = operation;
    this.status = status;
    this.code = code;
  }
  /** Worth another attempt later: no answer, rate limit, a server error. A rejected secret or body is not. */
  get retryable() { return this.status === 0 || this.status === 429 || this.status >= 500; }
}

/** @param {{baseUrl?: string, secret: string, fetchImpl?: typeof fetch, timeoutMs?: number, createHeroTimeoutMs?: number}} opts */
export function createServerApi({ baseUrl = DEFAULT_SERVER_URL, secret, fetchImpl = fetch, timeoutMs = 10000, createHeroTimeoutMs = 30000 }) {
  if (!secret) throw new TypeError('createServerApi needs the internal secret');
  const base = baseUrl.replace(/\/+$/, '');

  async function request(operation, method, path, body, { timeout = timeoutMs } = {}) {
    let res;
    try {
      res = await fetchImpl(`${base}/internal/bot/${path}`, {
        method,
        headers: { 'x-bot-secret': secret, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error', // the secret must never follow a redirect to another place
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      throw new ServerApiError(operation, 0, networkReason(e)); // e.message / e.cause can carry the URL: see netError.mjs
    }
    let json = null;
    try { json = await res.json(); } catch { /* not JSON: judged by the status below */ }
    if (!res.ok) {
      // The server's own error codes are short snake_case words; anything else (an echo of the request, a proxy page) is not repeated.
      const code = typeof json?.error === 'string' && /^[a-z0-9_]{1,64}$/.test(json.error) ? json.error : 'error';
      throw new ServerApiError(operation, res.status, code);
    }
    if (json === null || typeof json !== 'object') throw new ServerApiError(operation, res.status, 'response is not JSON');
    return json;
  }

  return {
    /**
     * The person pressed Start (or sent a command) in the bot chat. `canCreate` says whether the server would answer this person's "create for me" (docs/PROTOCOL.md);
     * an answer without it is a server that predates the field. `timeoutMs` shortens the wait for a caller that holds a reply back for the answer (the welcome message).
     * @param {{telegramId: number, username?: string | null}} report
     * @param {{timeoutMs?: number}} opts
     * @returns {Promise<{reachable: boolean, firstStart: boolean, canCreate?: boolean}>}
     */
    postStarted({ telegramId, username }, { timeoutMs: timeout = timeoutMs } = {}) {
      if (!isPositiveId(telegramId)) throw new TypeError('postStarted: telegramId must be a positive integer');
      return request('started', 'POST', 'started', { telegramId, username: nonEmptyString(username) }, { timeout });
    },
    /** The person blocked (true) or unblocked (false) the bot. @returns {Promise<{ok: boolean}>} */
    postBlocked({ telegramId, blocked }) {
      if (!isPositiveId(telegramId)) throw new TypeError('postBlocked: telegramId must be a positive integer');
      return request('blocked', 'POST', 'blocked', { telegramId, blocked: Boolean(blocked) });
    },
    /** The owner's daily numbers (D4 shape). @param {{days?: number}} opts */
    getStats({ days = 14 } = {}) {
      if (!Number.isInteger(days) || days < 1 || days > 90) throw new TypeError('getStats: days must be an integer from 1 to 90');
      return request('stats', 'GET', `stats?days=${days}`);
    },
    /**
     * The messages that are due (D10, D11). The server RESERVES them before handing them out: a message returned here is never returned again.
     * `group` (`texts` | `liveTexts` | `idleTexts`) says which text list of the kind to use. The shape is pinned by test/fixtures/due.sample.json.
     * @param {{limit?: number}} opts 1..50
     * @returns {Promise<{messages: Array<{id: number, telegramId: number, kind: string, variant: number, slots: Record<string, string | number>, group: string, buttons: string[]}>, pollAfterSeconds: number}>}
     */
    getDue({ limit = 20 } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new TypeError('getDue: limit must be an integer from 1 to 50');
      return request('due', 'GET', `due?limit=${limit}`);
    },
    /** What happened to one reserved message: `ok`, or the Telegram error code (403 = the person blocked the bot). @returns {Promise<{ok: boolean}>} */
    postSent({ id, ok, errorCode }) {
      if (!isPositiveId(id)) throw new TypeError('postSent: id must be a positive integer');
      if (errorCode !== undefined && errorCode !== null && !Number.isInteger(errorCode)) throw new TypeError('postSent: errorCode must be an integer');
      return request('sent', 'POST', 'sent', { id, ok: Boolean(ok), ...(errorCode === undefined || errorCode === null ? {} : { errorCode }) });
    },
    /**
     * The person chose (tapped or typed) the name of the hero. `name` is required and goes as it came: the server alone decides whether it is valid and free. The
     * server still has a nameless path (a generated name, N2) for a bot that predates the name choice; this bot never takes it, so an empty or missing name is a
     * TypeError here and can never turn into a generated one. Touches the database, so it gets the longer timeout.
     * @returns {Promise<{ok: true, created: boolean, heroName: string} | {ok: false, reason: string}>} reasons the bot knows: `name_taken`, `name_invalid`
     */
    postCreateHero({ telegramId, username, name }) {
      if (!isPositiveId(telegramId)) throw new TypeError('postCreateHero: telegramId must be a positive integer');
      if (nonEmptyString(name) === null) throw new TypeError('postCreateHero: name must be a non-empty string');
      return request('create-hero', 'POST', 'create-hero', { telegramId, username: nonEmptyString(username), name }, { timeout: createHeroTimeoutMs });
    },
    /**
     * The person tapped "create a hero": three free names to offer (N2), or the hero they already have. `firstName` and `username` (the Telegram profile) are optional and
     * are left out of the body when missing: without both the server proposes random free names (that is "random"). Touches the database, so it gets the longer timeout.
     * @returns {Promise<{ok: true, names: string[]} | {ok: true, created: false, heroName: string} | {ok: false, reason: string}>}
     */
    postNameOptions({ telegramId, firstName, username }) {
      if (!isPositiveId(telegramId)) throw new TypeError('postNameOptions: telegramId must be a positive integer');
      const first = nonEmptyString(firstName);
      const user = nonEmptyString(username);
      return request('name-options', 'POST', 'name-options', { telegramId, ...(first === null ? {} : { firstName: first }), ...(user === null ? {} : { username: user }) }, { timeout: createHeroTimeoutMs });
    },
    /** Mute (true) or unmute (false) the bot's messages about the hero. @returns {Promise<{ok: boolean}>} */
    postMute({ telegramId, muted }) {
      if (!isPositiveId(telegramId)) throw new TypeError('postMute: telegramId must be a positive integer');
      return request('mute', 'POST', 'mute', { telegramId, muted: Boolean(muted) });
    },
  };
}
