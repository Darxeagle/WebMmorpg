// One place that turns a failed fetch into text that is safe to log: `e.message` and `e.cause` of a failed fetch can carry the request URL (which holds
// the bot token for Telegram, and the secret's host for the game server), so only a short code is kept. Used by telegram.mjs and serverApi.mjs.

/** "network error (ECONNREFUSED)": the cause's code, else the error's name, else "unknown". Never the URL, query or message. */
export const networkReason = (e) => `network error (${e?.cause?.code ?? e?.name ?? 'unknown'})`;
