// The owner's daily numbers of the bot engagement build: how many players could not be reached, and how many became reachable.
// Asks the game server (GET /internal/bot/stats, DECISIONS D4); it never talks to Telegram and never reads the bot token.
//
//   node tools/telegram-bot/stats.mjs [--server URL] [--days N] [--json]
//
//   --server URL  the game server (default WEBRPG_SERVER_URL, else http://localhost:5000; /internal is not proxied by the public client host)
//   --days N      how many UTC days, 1..90 (default 14), oldest first
//   --json        print the server's JSON as is instead of the table
//
// The secret: environment Bot__InternalSecret, else `dotnet user-secrets` Bot:InternalSecret of server/src. It is never printed.
// Exit codes: 0 ok, 1 the server could not be asked or refused, 2 bad arguments.
import { pathToFileURL } from 'node:url';
import { loadInternalSecret, NO_SECRET_HELP, originOf, serverUrl } from './config.mjs';
import { createServerApi, ServerApiError } from './serverApi.mjs';

const USAGE = 'usage: node tools/telegram-bot/stats.mjs [--server URL] [--days N] [--json]   (N: 1..90)';

const COLUMNS = [
  ['logins', 'logins', 'players who logged in that day'],
  ['no-write', 'loginsWithoutWriteAccess', 'of them, logins that carried no write access (allows_write_to_pm)'],
  ['cohort', 'firstLoginsWithoutWriteAccess', 'players whose FIRST login was that day and had no write access'],
  ['reach', 'cohortReachableNow', 'of that cohort, reachable now (by allow or by Start)'],
  ['still', 'cohortStillNot', 'of that cohort, still not reachable'],
  ['+allow', 'becameReachableByAllow', 'became reachable that day by the first allow'],
  ['+start', 'becameReachableByStart', 'became reachable that day by the first Start'],
  ['blocked', 'blocked', 'blocked the bot that day'],
];

const NOW_KEYS = ['contacts', 'reachable', 'reachableByAllow', 'reachableByStart', 'notReachable', 'blocked', 'muted'];

/** The server's answer is not the D4 shape: a field the table prints is missing or is not a number (a renamed key must not print as 0). */
export class StatsShapeError extends Error {
  constructor(where) {
    super(`unexpected stats shape: ${where}`);
    this.name = 'StatsShapeError';
  }
}

/** Throws StatsShapeError unless every field the table prints is there. */
function checkShape(stats) {
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  if (stats === null || typeof stats !== 'object') throw new StatsShapeError('not an object');
  if (typeof stats.generatedAtUtc !== 'string') throw new StatsShapeError('generatedAtUtc');
  for (const key of NOW_KEYS) if (!isNum(stats.now?.[key])) throw new StatsShapeError(`now.${key}`);
  if (!Array.isArray(stats.days)) throw new StatsShapeError('days');
  stats.days.forEach((d, i) => {
    if (typeof d?.date !== 'string') throw new StatsShapeError(`days[${i}].date`);
    for (const [, key] of COLUMNS) if (!isNum(d[key])) throw new StatsShapeError(`days[${i}].${key}`);
  });
}

/** The server's stats (D4 shape) as a readable table with a legend and the `now` summary. Pure. Throws StatsShapeError when a field is missing. */
export function formatStats(stats) {
  checkShape(stats);
  const num = (v) => String(v);
  const days = stats.days;
  const width = (label, key) => Math.max(label.length, ...days.map((d) => num(d[key]).length));
  const widths = COLUMNS.map(([label, key]) => width(label, key));
  const dateWidth = Math.max(4, ...days.map((d) => d.date.length));
  const lines = [`Bot stats, generated ${stats.generatedAtUtc} (UTC days, oldest first)`, ''];
  lines.push(['date'.padEnd(dateWidth), ...COLUMNS.map(([label], i) => label.padStart(widths[i]))].join('  '));
  for (const d of days) lines.push([d.date.padEnd(dateWidth), ...COLUMNS.map(([, key], i) => num(d[key]).padStart(widths[i]))].join('  '));
  lines.push('', ...COLUMNS.map(([label, , meaning]) => `${label.padEnd(8)} ${meaning}`), '');
  const n = stats.now;
  lines.push(`now: ${num(n.contacts)} contacts, ${num(n.reachable)} reachable (${num(n.reachableByAllow)} by allow, ${num(n.reachableByStart)} by Start), `
    + `${num(n.notReachable)} not reachable, ${num(n.blocked)} blocked, ${num(n.muted)} muted`);
  return lines.join('\n');
}

/** One plain sentence for a failed call. Never includes the secret, the query or the URL's credentials. */
export function explainError(e, base) {
  if (e instanceof StatsShapeError) return `the game server answered, but ${e.message} (the server and this tool disagree on the stats keys: is one of them older?).`;
  if (!(e instanceof ServerApiError)) return 'unexpected failure while asking the game server';
  switch (e.status) {
    case 0: return `the game server at ${originOf(base)} did not answer (${e.code}). Is it running? Another address: --server <url>.`;
    case 503: return 'the game server answered 503 (bot_internal_not_configured): it has no Bot:InternalSecret, or one shorter than 32 characters.';
    case 401: return 'the game server rejected the secret (401): is Bot:InternalSecret the same on both sides?';
    case 429: return 'the game server answered 429: too many failed attempts from this address, try again in a minute.';
    default: return `the game server answered ${e.status} (${e.code}).`;
  }
}

function parseArgs(argv) {
  const opts = { server: null, days: 14, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--server' || a === '--days') {
      const v = argv[++i];
      if (v === undefined) return null;
      if (a === '--server') opts.server = v; else opts.days = /^\d{1,3}$/.test(v) ? Number(v) : NaN;
    } else if (a.startsWith('--server=')) opts.server = a.slice('--server='.length);
    else if (a.startsWith('--days=')) opts.days = /^\d{1,3}$/.test(a.slice('--days='.length)) ? Number(a.slice('--days='.length)) : NaN;
    else return null;
  }
  if (!Number.isInteger(opts.days) || opts.days < 1 || opts.days > 90) return null;
  if (opts.server !== null && !/^https?:\/\/[^/\s]/i.test(opts.server)) return null;
  return opts;
}

/** @returns {Promise<number>} the exit code */
export async function run(argv, { env = process.env, out = console.log, err = console.error, loadSecret = loadInternalSecret, fetchImpl = fetch } = {}) {
  const opts = parseArgs(argv);
  if (!opts) { err(USAGE); return 2; }
  const found = loadSecret();
  if (!found) { err(NO_SECRET_HELP); return 1; }
  const base = opts.server ?? serverUrl(env);
  try {
    const stats = await createServerApi({ baseUrl: base, secret: found.secret, fetchImpl }).getStats({ days: opts.days });
    out(opts.json ? JSON.stringify(stats, null, 2) : formatStats(stats));
    return 0;
  } catch (e) {
    err(explainError(e, base));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await run(process.argv.slice(2));
