// The text pack (shared/bot/texts.json, written by the Game Designer) and the offline check of every Telegram limit.
// Nothing here talks to Telegram.
import { existsSync, readFileSync } from 'node:fs';
import { LOCAL_TEXT_KEYS } from './language.mjs';

/** Telegram's documented limits, plus the project's own rules (marked "own"). */
export const LIMITS = {
  name: 64,
  shortDescription: 120,
  description: 512,
  welcome: 1000, // own: the welcome (and the optional welcomePlayOnly) is the caption of the /start animation, which Telegram caps at 1024 characters (a text message would allow 4096)
  help: 4096,
  playButton: 64, // own
  commandsMax: 100,
  commandName: 32,
  commandDescription: 256,
  menuButtonText: 16, // own
  miniAppTitle: 32, // own (conservative)
  miniAppDescription: 255, // own (conservative)
};

/** The commands bot.mjs answers. A listed command outside this set would do nothing, so the check refuses it. */
export const HANDLED_COMMANDS = ['start', 'play', 'help', 'notify'];

const HTML_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'a', 'code', 'pre', 'tg-spoiler', 'span', 'blockquote']);

export function loadTexts(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * The overlay of the texts pack for one language (`texts.en.json` next to `texts.json`: only the keys of the flow, see language.mjs), or null when there is no such file.
 * Throws, naming the file, when it is not JSON.
 */
export function loadTextsOverlay(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`${path}: ${e.message}`);
  }
}

/** String.length counts UTF-16 units: the strict reading of Telegram's limits. */
const len = (s) => s.length;

/** Telegram's HTML syntax check of one text: supported tags only, balanced, no bare "<" or "&". Pushes a message per problem onto `errors`. Also used by engagementData.mjs. */
export function checkHtml(text, label, errors) {
  const stack = [];
  const re = /<(\/?)([a-zA-Z][\w-]*)[^>]*>/g;
  let m;
  while ((m = re.exec(text))) {
    const tag = m[2].toLowerCase();
    if (!HTML_TAGS.has(tag)) { errors.push(`${label}: unsupported HTML tag <${tag}>`); continue; }
    if (m[1]) {
      if (stack.pop() !== tag) errors.push(`${label}: closing </${tag}> does not match`);
    } else stack.push(tag);
  }
  if (stack.length) errors.push(`${label}: unclosed <${stack.pop()}>`);
  const bare = text.replace(re, '');
  if (/</.test(bare)) errors.push(`${label}: a bare "<" (write &lt;)`);
  if (/&(?!(amp|lt|gt|quot);|#\d+;)/.test(bare)) errors.push(`${label}: a bare "&" (write &amp;)`);
}

/** @returns {{errors: string[], warnings: string[], counts: Record<string, string>}} */
export function validateTexts(t) {
  const errors = [];
  const warnings = [];
  const counts = {};

  const str = (value, label, max) => {
    if (typeof value !== 'string') { errors.push(`${label}: missing or not a string`); return false; }
    if (value.trim() === '') { errors.push(`${label}: empty`); return false; }
    counts[label] = `${len(value)}/${max}`;
    if (len(value) > max) errors.push(`${label}: ${len(value)} characters, limit ${max}`);
    return true;
  };

  str(t.name, 'name', LIMITS.name);
  str(t.shortDescription, 'shortDescription', LIMITS.shortDescription);
  str(t.description, 'description', LIMITS.description);
  if (str(t.welcome, 'welcome', LIMITS.welcome)) checkHtml(t.welcome, 'welcome', errors);
  // Optional: the caption of the /start animation for the Play-only keyboard (the server did not offer "create for me"); absent means `welcome` is used there too.
  // Present, it follows the same limit and HTML rules as `welcome`.
  if (t.welcomePlayOnly !== undefined && str(t.welcomePlayOnly, 'welcomePlayOnly', LIMITS.welcome)) checkHtml(t.welcomePlayOnly, 'welcomePlayOnly', errors);
  str(t.playButton, 'playButton', LIMITS.playButton);
  if (str(t.help, 'help', LIMITS.help)) checkHtml(t.help, 'help', errors);
  str(t.menuButtonText, 'menuButtonText', LIMITS.menuButtonText);
  str(t.pitch, 'pitch', 1000);

  if (!Array.isArray(t.commands) || t.commands.length === 0) errors.push('commands: missing or empty');
  else {
    if (t.commands.length > LIMITS.commandsMax) errors.push(`commands: ${t.commands.length} entries, limit ${LIMITS.commandsMax}`);
    const seen = new Set();
    for (const [i, c] of t.commands.entries()) {
      const label = `commands[${i}]`;
      if (typeof c?.command !== 'string' || !/^[a-z0-9_]{1,32}$/.test(c.command)) errors.push(`${label}.command: 1-32 lowercase English letters, digits, underscores`);
      else {
        if (seen.has(c.command)) errors.push(`${label}.command: "${c.command}" listed twice`);
        seen.add(c.command);
        if (!HANDLED_COMMANDS.includes(c.command)) errors.push(`${label}.command: "${c.command}" is not answered by bot.mjs (it handles ${HANDLED_COMMANDS.join(', ')})`);
      }
      if (typeof c?.description !== 'string' || c.description.length < 1 || c.description.length > LIMITS.commandDescription) errors.push(`${label}.description: 1-${LIMITS.commandDescription} characters`);
    }
    for (const need of ['start', 'help']) if (!seen.has(need)) warnings.push(`commands: "${need}" is not listed`);
  }

  const app = t.miniApp ?? {};
  str(app.title, 'miniApp.title', LIMITS.miniAppTitle);
  str(app.description, 'miniApp.description', LIMITS.miniAppDescription);
  if (typeof app.shortName !== 'string' || !/^[a-z0-9_]{3,30}$/.test(app.shortName)) errors.push('miniApp.shortName: 3-30 latin lowercase letters, digits, underscores');

  // Brief: the public texts must not use the word Lineage or any of its marks.
  const public_ = { name: t.name, shortDescription: t.shortDescription, description: t.description, welcome: t.welcome, welcomePlayOnly: t.welcomePlayOnly, help: t.help, pitch: t.pitch, 'miniApp.title': app.title, 'miniApp.description': app.description };
  for (const [key, value] of Object.entries(public_)) {
    if (typeof value === 'string' && /lineage/i.test(value)) errors.push(`${key}: contains "Lineage" (third-party trademark, see the brief)`);
  }
  return { errors, warnings, counts };
}

/**
 * Checks an overlay of the texts pack (`texts.<lang>.json`) against the Russian pack `base`: it is a PARTIAL copy of the structure, so a missing key is only a warning
 * (the Russian text is used), but a key the Russian pack does not have is an error, and a key that is there must obey the Russian key's limit and HTML rules. Only the
 * keys of the flow (LOCAL_TEXT_KEYS) are read by the bot; any other key is a warning ("not used").
 * @returns {{errors: string[], warnings: string[], counts: Record<string, string>}}
 */
export function validateTextsOverlay(overlay, base, lang = 'en') {
  const errors = [];
  const warnings = [];
  const counts = {};
  const file = `texts.${lang}.json`;
  if (overlay === null || typeof overlay !== 'object' || Array.isArray(overlay)) return { errors: [`${file}: not an object`], warnings, counts };
  for (const key of Object.keys(overlay)) {
    if (LOCAL_TEXT_KEYS.includes(key)) continue;
    if (base && Object.hasOwn(base, key)) warnings.push(`${file}: "${key}" is not used (only ${LOCAL_TEXT_KEYS.join(', ')} are localized)`);
    else errors.push(`${file}: "${key}" is not a key of texts.json`);
  }
  for (const key of LOCAL_TEXT_KEYS) {
    const value = overlay[key];
    const label = `${lang}.${key}`;
    if (value === undefined) {
      if (key !== 'welcomePlayOnly') warnings.push(`${file}: "${key}" is missing: the Russian text is used`);
      continue;
    }
    if (typeof value !== 'string') { errors.push(`${label}: not a string`); continue; }
    if (value.trim() === '') { errors.push(`${label}: empty`); continue; }
    const max = key === 'playButton' ? LIMITS.playButton : LIMITS.welcome;
    counts[label] = `${len(value)}/${max}`;
    if (len(value) > max) errors.push(`${label}: ${len(value)} characters, limit ${max}`);
    if (key !== 'playButton') checkHtml(value, label, errors);
    if (/lineage/i.test(value)) errors.push(`${label}: contains "Lineage" (third-party trademark, see the brief)`);
  }
  return { errors, warnings, counts };
}
