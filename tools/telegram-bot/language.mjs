// The language of the pictures and texts of the first-message flow (brief .claude/design/first-message/BRIEF.md, "Languages"). The bot picks it per update from
// Telegram's `language_code` of the person who wrote or tapped: the same rule as the client's clientJS/src/i18n/detect.js (`ru` and `ru-*` give Russian, anything
// else, a missing code included, gives English). Russian is the language of every file of the bot; English is a set of overlays that carry only the keys of the flow.
// Nothing here talks to Telegram or reads a file.

/** The languages the flow has. Russian is the base (every key exists); the others are overlays that fall back to it. */
export const LANGUAGES = ['en', 'ru'];
export const BASE_LANGUAGE = 'ru';
export const DEFAULT_LANGUAGE = 'en';

/** The keys of `texts.json` that the flow localizes: the welcome (with and without the create button) and the label of the Play button on it. */
export const LOCAL_TEXT_KEYS = ['welcome', 'welcomePlayOnly', 'playButton'];
/**
 * The message kinds and button labels of `messages.json` that the flow localizes: the name step (`namePrompt`, `nameTaken`, `nameLost`, `nameInvalid`), the answers that end
 * it (`createFail`, and `createDone` / `createExists` with their `enter` button: the player who started in English would otherwise get the confirmation in Russian), and the
 * labels of the buttons on them. The nudges, the story and event messages, `muteDone` / `unmuteDone` and the Play button's `/play` and `/help` replies stay Russian.
 */
export const LOCAL_KINDS = ['namePrompt', 'nameTaken', 'nameLost', 'nameInvalid', 'createFail', 'createDone', 'createExists'];
export const LOCAL_BUTTONS = ['create', 'enter', 'useName', 'random'];

/**
 * `ru` or `ru-RU` (any case, `-` or `_`) is Russian; every other code, an empty one, none or a non-string is English.
 * @param {{language_code?: unknown} | null | undefined} from the `from` of a message or a callback query
 * @returns {'ru' | 'en'}
 */
export function languageOf(from) {
  const code = typeof from?.language_code === 'string' ? from.language_code : '';
  return code.trim().toLowerCase().split(/[-_]/)[0] === 'ru' ? 'ru' : 'en';
}

/** The languages to try for `lang`, best first: its own, then the other one (a picture or a text may be missing in one of them). */
export const languageChain = (lang) => (lang === 'ru' ? ['ru', 'en'] : ['en', 'ru']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const filled = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Whether `overlay` (the parsed `texts.<lang>.json`; for Russian the base itself) has the caption the welcome needs: `welcome` with the create button, `welcomePlayOnly`
 * or else `welcome` without it. A language whose caption is missing cannot go under its own picture.
 */
export function hasWelcomeText(own, hasCreate) {
  if (!isObj(own)) return false;
  return filled(own.welcome) || (!hasCreate && filled(own.welcomePlayOnly));
}

/**
 * The texts pack of one language: the Russian pack with the keys of the flow replaced by the overlay's, key by key. Within one language the Play-only welcome falls back to
 * that language's own `welcome` before the Russian one, so a caption never turns Russian when an English one is there. Pure; `texts` is returned as it is for Russian
 * or without an overlay.
 */
export function textsFor(texts, translations, lang) {
  const own = lang === BASE_LANGUAGE ? null : translations?.[lang];
  if (!isObj(own)) return texts;
  const merged = { ...texts };
  for (const key of LOCAL_TEXT_KEYS) if (filled(own[key])) merged[key] = own[key];
  if (!filled(own.welcomePlayOnly) && filled(own.welcome)) merged.welcomePlayOnly = own.welcome;
  return merged;
}

/**
 * The engagement data of one language: the Russian data with the kinds and buttons of the flow replaced by the overlay's (`data.translations[lang]`, the parsed
 * `messages.<lang>.json`), key by key. Everything else stays Russian: only the flow is localized. Pure; `data` is returned as it is for Russian or without an overlay.
 */
export function dataFor(data, lang) {
  const own = lang === BASE_LANGUAGE ? null : data?.translations?.[lang];
  if (!isObj(own) || !isObj(data?.messages)) return data;
  const messages = { ...data.messages, buttons: { ...data.messages.buttons } };
  for (const kind of LOCAL_KINDS) {
    if (hasOwnKind(data, lang, kind)) messages[kind] = { ...data.messages[kind], texts: own[kind].texts, slots: Array.isArray(own[kind].slots) ? own[kind].slots : data.messages[kind]?.slots ?? [] };
  }
  for (const key of LOCAL_BUTTONS) if (filled(own.buttons?.[key])) messages.buttons[key] = own.buttons[key];
  return { ...data, messages };
}

/** Whether the language has its OWN texts for `kind` (Russian: the base ones): a picture of that language may carry a caption of that kind. */
export function hasOwnKind(data, lang, kind) {
  const entry = lang === BASE_LANGUAGE ? data?.messages?.[kind] : data?.translations?.[lang]?.[kind];
  return isObj(entry) && Array.isArray(entry.texts) && entry.texts.length > 0 && entry.texts.every(filled);
}
