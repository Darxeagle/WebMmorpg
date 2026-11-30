// A minimal Telegram Bot API client. The token is part of the request URL, so no error text built here ever includes the URL.
import { randomBytes } from 'node:crypto';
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

/** A name in a Content-Disposition header: ours, never a person's, but a quote or a line break would still break the header, so they cannot get in. */
const headerValue = (v) => String(v).replace(/["\r\n]/g, '_');

/**
 * The body of a call that uploads files (Bot API: multipart/form-data): every parameter is a form field (an object, like `reply_markup` or `media`, as its JSON
 * text, as the Bot API wants it), every file one more field. Written by hand and not with FormData: FormData turns every line break of a text field into CRLF, and
 * a caption with an empty line must reach Telegram exactly as it is.
 * @returns {{body: Buffer, contentType: string}}
 */
function multipartBody(params, files) {
  const boundary = `----webrpg-${randomBytes(16).toString('hex')}`;
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const text = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${headerValue(key)}"\r\n\r\n`), Buffer.from(text, 'utf8'), Buffer.from('\r\n'));
  }
  for (const [field, file] of Object.entries(files)) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${headerValue(field)}"; filename="${headerValue(file.filename)}"\r\nContent-Type: ${headerValue(file.type ?? 'application/octet-stream')}\r\n\r\n`),
      Buffer.from(file.data),
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** @param {{token: string, base?: string, fetchImpl?: typeof fetch}} opts */
export function createApi({ token, base = DEFAULT_API_BASE, fetchImpl = fetch }) {
  /**
   * @param {string} method a Bot API method
   * @param {object} params its parameters (JSON, or form fields when `files` is given)
   * @param {{timeoutMs?: number, files?: Record<string, {data: Uint8Array, filename: string, type?: string}>}} opts `files`: the uploads, by form field name
   *   (`attach://<field>` in an InputMedia points at one)
   */
  async function call(method, params = {}, { timeoutMs = 30000, files } = {}) {
    let res;
    const upload = files && Object.keys(files).length > 0 ? multipartBody(params, files) : null;
    try {
      res = await fetchImpl(`${base}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': upload ? upload.contentType : 'application/json' },
        body: upload ? upload.body : JSON.stringify(params),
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
