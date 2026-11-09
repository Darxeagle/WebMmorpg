// The point-0 check of the bot engagement build: can the bot message a person who allowed writes in the Mini App but never pressed
// Start? Sends ONE fixed, neutral message (no buttons) to the given Telegram id and prints the verdict.
//
//   node tools/telegram-bot/probe.mjs <telegramId>           DRY RUN (default): offline, no network, the token is not even read
//   node tools/telegram-bot/probe.mjs <telegramId> --send    SENDS the message to that person. Only with the owner's explicit yes.
//
// With --send the only output is `ok` or `error <code> <description>` (Telegram's answer; never the token or the URL).
// Exit codes: 0 ok / dry run, 1 Telegram refused or no token, 2 bad arguments. The text is fixed on purpose: it is not part of texts.json.
import { pathToFileURL } from 'node:url';
import { apiBase, loadBotToken, NO_TOKEN_HELP } from './config.mjs';
import { createApi, TelegramError } from './telegram.mjs';

export const PROBE_TEXT = 'Это тестовое сообщение от бота игры, отвечать на него не нужно.';
const USAGE = 'usage: node tools/telegram-bot/probe.mjs <telegramId> [--send]   (the id: a positive whole number, the person\'s Telegram user id)';

/** @returns {Promise<number>} the exit code */
export async function run(argv, { env = process.env, out = console.log, err = console.error, loadToken = loadBotToken, fetchImpl = fetch } = {}) {
  const flags = argv.filter((a) => a.startsWith('--'));
  const positional = argv.filter((a) => !a.startsWith('--'));
  const id = positional.length === 1 && /^[1-9][0-9]{0,15}$/.test(positional[0]) ? Number(positional[0]) : null;
  if (id === null || !Number.isSafeInteger(id) || flags.some((f) => f !== '--send')) {
    err(USAGE);
    return 2;
  }
  if (!flags.includes('--send')) {
    out('DRY RUN: offline, nothing is sent to Telegram, no token is read.');
    out(`would send to ${id}, no buttons: ${PROBE_TEXT}`);
    out('To really send it, run with --send (owner\'s go required).');
    return 0;
  }
  const found = loadToken();
  if (!found) { err(NO_TOKEN_HELP); return 1; }
  const api = createApi({ token: found.token, base: apiBase(env), fetchImpl });
  try {
    await api.call('sendMessage', { chat_id: id, text: PROBE_TEXT });
    out('ok');
    return 0;
  } catch (e) {
    out(e instanceof TelegramError ? `error ${e.code} ${e.description}` : 'error 0 unexpected failure');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await run(process.argv.slice(2));
