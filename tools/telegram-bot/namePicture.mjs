// The picture of the name step: the name window of the real client (the artist's template.png, an empty field) with a name typed into the field and a
// caret after it, as the real client's field would show it. One window per language: shared/bot/assets/name-window/<lang>/ holds `template.png` and `spec.json` (the
// numbers: where the text starts, its size, colour and limits, the caret); the open font sits once in name-window/ and each spec names it by a path relative to its own
// folder (`../NotoSans-Regular.ttf`). A picture is drawn per request.
//
// The drawing is done by @napi-rs/canvas (prebuilt Skia binaries from npm: no system packages, so it installs in release/Dockerfile.bot as it is). It is
// imported only when a renderer is made, so a bot without the package (or on a platform it has no binary for) still runs: bot.mjs then logs one line and
// the name step falls back to its text messages. Nothing here talks to Telegram.
//
//   const picture = await loadNamePicture({ dir });   // dir = one language's folder; throws when a file is missing or the spec is wrong
//   const png = await picture.render('Maksimor');     // a PNG Buffer; rejects when the name cannot be drawn
//   const pictures = await loadNamePictures();        // { en, ru }: every language folder that loads (a missing or broken one is just not there)
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { DEFAULT_NAME_WINDOW_DIR } from './config.mjs';
import { LANGUAGES } from './language.mjs';

/** How many rendered names are kept (the name of a popular first name comes back for every player who has it; a PNG is about 100 KB). */
export const NAME_PICTURE_CACHE_SIZE = 64;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
/** A drive letter or a URL scheme at the start of a path: not relative to the spec's folder. */
const URLISH_RE = /^(?:[A-Za-z]:|[a-z][a-z0-9+.-]*:\/\/)/i;
/** A character class body as the spec writes it: single letters, digits and underscores, and ranges of them (`A-Za-z0-9_`). */
const CHARSET_RE = /^(?:[A-Za-z0-9]-[A-Za-z0-9]|[A-Za-z0-9_])+$/;

/**
 * Checks the shape of spec.json (the artist's file) and returns the numbers the renderer uses. Throws ONE error that lists every problem.
 * @returns {{width: number, height: number, template: string, font: string, sizePx: number, minSizePx: number, color: string, x: number, baselineY: number, maxWidth: number, maxChars: number, charset: string,
 *            caret: {color: string, width: number, height: number, aboveBaseline: number, gap: number}}}
 */
export function parseSpec(spec) {
  const problems = [];
  const section = (key) => { if (isObj(spec?.[key])) return spec[key]; problems.push(`${key}: missing or not an object`); return {}; };
  const num = (obj, where, key, { min = 0, integer = false } = {}) => {
    const v = obj[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (integer && !Number.isInteger(v))) { problems.push(`${where}.${key}: must be ${integer ? 'a whole' : 'a'} number >= ${min}`); return min; }
    return v;
  };
  const color = (obj, where, key) => { if (typeof obj[key] === 'string' && COLOR_RE.test(obj[key])) return obj[key]; problems.push(`${where}.${key}: must be #rrggbb`); return '#000000'; };
  const file = (obj, where, key) => { // a plain file name of the spec's own folder
    const v = obj[key];
    if (typeof v === 'string' && v !== '' && basename(v) === v && !v.includes('\\') && v !== '..') return v;
    problems.push(`${where}.${key}: must be a file name next to spec.json`);
    return '';
  };
  const relativePath = (obj, where, key) => { // a path relative to the spec's own folder, `..` allowed (the font is shared by the language folders), never absolute
    const v = obj[key];
    if (typeof v === 'string' && v.trim() !== '' && !v.includes('\\') && !v.includes('\0') && !isAbsolute(v) && !URLISH_RE.test(v)) return v;
    problems.push(`${where}.${key}: must be a path relative to the folder of spec.json (for example ../NotoSans-Regular.ttf)`);
    return '';
  };

  const image = section('image');
  const text = section('text');
  const caret = section('caret');
  const out = {
    width: num(image, 'image', 'width', { min: 1, integer: true }),
    height: num(image, 'image', 'height', { min: 1, integer: true }),
    template: file(image, 'image', 'template'),
    font: relativePath(text, 'text', 'font'),
    sizePx: num(text, 'text', 'sizePx', { min: 1 }),
    minSizePx: num(text, 'text', 'minSizePx', { min: 1 }),
    color: color(text, 'text', 'color'),
    x: num(text, 'text', 'x'),
    baselineY: num(text, 'text', 'baselineY'),
    maxWidth: num(text, 'text', 'maxWidth', { min: 1 }),
    maxChars: num(text, 'text', 'maxChars', { min: 1, integer: true }),
    charset: typeof text.charset === 'string' && CHARSET_RE.test(text.charset) ? text.charset : (problems.push('text.charset: must be a class of letters, digits, _ and ranges (A-Za-z0-9_)'), ''),
    caret: {
      color: color(caret, 'caret', 'color'),
      width: num(caret, 'caret', 'width', { min: 1 }),
      height: num(caret, 'caret', 'height', { min: 1 }),
      aboveBaseline: num(caret, 'caret', 'aboveBaseline'),
      gap: num(caret, 'caret', 'gap'),
    },
  };
  if (text.align !== undefined && text.align !== 'left') problems.push('text.align: only "left" is drawn');
  if (out.minSizePx > out.sizePx) problems.push('text.minSizePx is bigger than text.sizePx');
  if (problems.length) throw new Error(`name window spec: ${problems.join('; ')}`);
  return out;
}

let fontCounter = 0;
const fontFamilies = new Map(); // absolute font path -> the alias it was registered under: the registry is global to the process, and two languages share one font file

/**
 * Reads one language's folder and makes the renderer. `canvas` is the @napi-rs/canvas module (the default is imported here, lazily). Throws when the package, a file or
 * the spec is not usable, or when the template is not the size the spec says.
 * @returns {Promise<{render: (name: string) => Promise<Buffer>, width: number, height: number, canDraw: (name: unknown) => boolean}>}
 */
export async function loadNamePicture({ dir, canvas }) {
  const { createCanvas, loadImage, GlobalFonts } = canvas ?? await import('@napi-rs/canvas');
  let raw;
  try { raw = JSON.parse(await readFile(join(dir, 'spec.json'), 'utf8')); } catch (e) { throw new Error(`name window spec.json: ${e.code ?? e.message}`); }
  const spec = parseSpec(raw);
  const template = await loadImage(await readFile(join(dir, spec.template)));
  if (template.width !== spec.width || template.height !== spec.height) throw new Error(`name window: ${spec.template} is ${template.width}x${template.height}, the spec says ${spec.width}x${spec.height}`);
  const fontPath = resolve(dir, spec.font);
  let family = fontFamilies.get(fontPath);
  if (!family) {
    family = `name-window-${++fontCounter}`; // one alias per font file
    let registered = false;
    try { registered = Boolean(GlobalFonts.registerFromPath(fontPath, family)); } catch { /* a missing file or one that is no font: one plain reason below */ }
    if (!registered) throw new Error(`name window: the font ${spec.font} could not be loaded`);
    fontFamilies.set(fontPath, family);
  }
  const drawable = new RegExp(`^[${spec.charset}]{1,${spec.maxChars}}$`);
  const canDraw = (name) => typeof name === 'string' && drawable.test(name);

  async function draw(name) {
    const c = createCanvas(spec.width, spec.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(template, 0, 0);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    // The size shrinks by 1 px while the name is wider than the room (never below the minimum); the baseline stays (spec.json "shrink").
    let size = spec.sizePx;
    ctx.font = `${size}px "${family}"`;
    while (ctx.measureText(name).width > spec.maxWidth && size > spec.minSizePx) { size -= 1; ctx.font = `${size}px "${family}"`; }
    ctx.fillStyle = spec.color;
    ctx.fillText(name, spec.x, spec.baselineY);
    // The caret is a plain rectangle on whole pixels (no antialiasing), right after the drawn name.
    const caretX = Math.round(spec.x + ctx.measureText(name).width + spec.caret.gap);
    ctx.fillStyle = spec.caret.color;
    ctx.fillRect(caretX, Math.round(spec.baselineY - spec.caret.aboveBaseline), spec.caret.width, spec.caret.height);
    return c.encode('png');
  }

  const cache = new Map(); // name -> Promise<Buffer>, oldest first
  return {
    width: spec.width,
    height: spec.height,
    canDraw,
    /** The picture of `name` as a PNG. A name outside the spec's charset and length is refused (the font has no other letters); a failed draw is not cached. */
    render(name) {
      if (!canDraw(name)) return Promise.reject(new Error(`the name cannot be drawn (it must match [${spec.charset}]{1,${spec.maxChars}})`));
      let made = cache.get(name);
      if (made) { cache.delete(name); cache.set(name, made); return made; }
      made = draw(name);
      cache.set(name, made);
      made.catch(() => { if (cache.get(name) === made) cache.delete(name); });
      while (cache.size > NAME_PICTURE_CACHE_SIZE) cache.delete(cache.keys().next().value);
      return made;
    },
  };
}

/**
 * The renderers of every language folder under `dir` (`en/`, `ru/`, ...) that loads, by language code. A folder that is missing or broken is left out and `log` says why
 * in one line, so the name step of that language falls back (engagement.mjs: the other language's picture, else the text prompt); this never throws.
 * @returns {Promise<Record<string, Awaited<ReturnType<typeof loadNamePicture>>>>}
 */
export async function loadNamePictures({ dir = DEFAULT_NAME_WINDOW_DIR, languages = LANGUAGES, canvas, log = () => {} } = {}) {
  const pictures = {};
  for (const lang of languages) {
    try {
      pictures[lang] = await loadNamePicture({ dir: join(dir, lang), canvas });
    } catch (e) {
      log(`name picture ${lang} off (${e.message})`);
    }
  }
  return pictures;
}
