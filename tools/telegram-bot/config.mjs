// Configuration shared by bot.mjs, apply.mjs, probe.mjs and stats.mjs. The bot token and the internal secret are read ONLY from
// configuration and are never printed or written.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The Mini App URL registered in BotFather (see the brief). */
export const DEFAULT_MINIAPP_URL = 'https://webrpg.darxeagle.com/play/';
export const DEFAULT_TEXTS_PATH = resolve(repoRoot, 'shared', 'bot', 'texts.json');
/** The engagement data (messages.json, rules.json, names.json): the Game Designer's files; the bot image copies the folder to the same relative place. */
export const DEFAULT_ENGAGEMENT_DATA_DIR = resolve(repoRoot, 'shared', 'bot', 'engagement');
/** The bot's final profile pictures (bot-profile.png, description-picture.png, miniapp-photo.png), set in BotFather by hand. */
export const DEFAULT_ASSETS_DIR = resolve(repoRoot, 'shared', 'bot', 'assets');
/**
 * The animation the first message carries (the name window with a blinking caret) in each language, and the folder of the name picture: one subfolder per language
 * (`en/`, `ru/`, each with template.png and spec.json) and the font once next to them, which each spec names by a path relative to its own folder. The bot image copies
 * both to the same relative place.
 */
export const startGifPath = (lang, dir = DEFAULT_ASSETS_DIR) => resolve(dir, `start.${lang}.gif`);
export const DEFAULT_NAME_WINDOW_DIR = resolve(DEFAULT_ASSETS_DIR, 'name-window');
export const DEFAULT_API_BASE ='https://api.telegram.org';
/** The game server as seen from the dev PC; inside the release compose network the bot gets WEBRPG_SERVER_URL=http://server:5000. */
export const DEFAULT_SERVER_URL = 'http://localhost:5000';

export const textsPath = (env = process.env) => env.WEBRPG_BOT_TEXTS || DEFAULT_TEXTS_PATH;
/** The overlay of the texts pack for one language: `texts.json` -> `texts.en.json` in the same folder (another pack file gets its own `<name>.en.json`). */
export const textsOverlayPath = (lang, env = process.env) => textsPath(env).replace(/(\.json)?$/i, `.${lang}.json`);
export const engagementDataDir = (env = process.env) => env.WEBRPG_ENGAGEMENT_DATA || DEFAULT_ENGAGEMENT_DATA_DIR;
export const miniAppUrl = (env = process.env) => env.WEBRPG_MINIAPP_URL || DEFAULT_MINIAPP_URL;
export const apiBase = (env = process.env) => env.TELEGRAM_API_BASE || DEFAULT_API_BASE; // overridable: the tests talk to a local fake
export const serverUrl = (env = process.env) => env.WEBRPG_SERVER_URL || DEFAULT_SERVER_URL;
/** A URL as it may be printed: scheme, host and port only (no credentials, path or query). */
export function originOf(url) {
  try { return new URL(url).origin; } catch { return '(not a valid URL)'; }
}

/**
 * A secret, from (in order) the given environment variables or `dotnet user-secrets` of server/src.
 * @returns {{value: string, source: string} | null} `source` says where it came from (never the value)
 */
function readSecret(envNames, secretKey, { env, spawn }) {
  for (const name of envNames) {
    const v = env[name]?.trim();
    if (v) return { value: v, source: `environment ${name}` };
  }
  const r = spawn('dotnet', ['user-secrets', 'list', '--project', resolve(repoRoot, 'server', 'src')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status === 0 && typeof r.stdout === 'string') {
    const prefix = new RegExp(`^${secretKey}\\s*=\\s*`);
    const line = r.stdout.split(/\r?\n/).find((l) => prefix.test(l));
    const v = line?.replace(prefix, '').trim();
    if (v) return { value: v, source: 'dotnet user-secrets (server/src)' };
  }
  return null;
}

/**
 * The bot token, from (in order) the environment variables the game server also reads, or `dotnet user-secrets` of server/src.
 * @returns {{token: string, source: string} | null} `source` says where it came from (never the value)
 */
export function loadBotToken({ env = process.env, spawn = spawnSync } = {}) {
  const found = readSecret(['Telegram__BotToken', 'WEBRPG_TELEGRAM_BOT_TOKEN'], 'Telegram:BotToken', { env, spawn });
  return found && { token: found.value, source: found.source };
}

/**
 * The secret shared with the game server (`Bot:InternalSecret`, header X-Bot-Secret of /internal/bot), from the environment
 * variable the server also reads or `dotnet user-secrets` of server/src.
 * @returns {{secret: string, source: string} | null} `source` says where it came from (never the value)
 */
export function loadInternalSecret({ env = process.env, spawn = spawnSync } = {}) {
  const found = readSecret(['Bot__InternalSecret'], 'Bot:InternalSecret', { env, spawn });
  return found && { secret: found.value, source: found.source };
}

export const NO_TOKEN_HELP =
  'No bot token. Set it with `dotnet user-secrets set "Telegram:BotToken" "<token>"` (run in server/src) or the environment variable Telegram__BotToken.';
export const NO_SECRET_HELP =
  'No internal secret. Set it with `dotnet user-secrets set "Bot:InternalSecret" "<32+ characters>"` (run in server/src, the server reads the same key) or the environment variable Bot__InternalSecret.';
