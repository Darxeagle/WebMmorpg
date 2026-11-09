// A minimal Telegram Bot API client. The token is part of the request URL, so no error text built here ever includes the URL.
import { DEFAULT_API_BASE } from './config.mjs';
import { networkReason } from './netError.mjs';

export class TelegramError extends Error {
  constructor(method, code, description, retryAfter) {
    super(`${method}: ${code} ${description}`);
    this.name = 'TelegramError';
    this.method = method;
    this.code = code;
    this.description = description;
    this.retryAfter = retryAfter;
  }
}

/** @param {{token: string, base?: string, fetchImpl?: typeof fetch}} opts */
export function createApi({ token, base = DEFAULT_API_BASE, fetchImpl = fetch }) {
  async function call(method, params = {}, { timeoutMs = 30000 } = {}) {
    let res;
    try {
      res = await fetchImpl(`${base}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new TelegramError(method, 0, networkReason(e)); // the URL holds the token: see netError.mjs
    }
    let body;
    try { body = await res.json(); } catch { throw new TelegramError(method, res.status, 'response is not JSON'); }
    if (!body.ok) throw new TelegramError(method, body.error_code ?? res.status, body.description ?? 'unknown error', body.parameters?.retry_after);
    return body.result;
  }
  return { call };
}
