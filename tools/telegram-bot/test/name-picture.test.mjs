// The renderer of the name picture (namePicture.mjs): the spec check, the drawing (the name left aligned in the field, the caret right after it, nothing else changed),
// the shrink of a long name, the cache and the refusals, and the per-language folders (en/, ru/ with the font shared one level up). Most tests run on a SYNTHETIC window of
// this folder's fixtures (en/: 400x300, a white text and a pure red caret; ru/: 420x300, a yellow text and a pure green caret, so a test can tell them apart); one test
// checks the shipped files of shared/bot/assets/name-window (the artist's) of both languages against their own spec. Nothing here talks to Telegram.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { DEFAULT_NAME_WINDOW_DIR, startGifPath } from '../config.mjs';
import { LANGUAGES } from '../language.mjs';
import { loadNamePicture, loadNamePictures, NAME_PICTURE_CACHE_SIZE, parseSpec } from '../namePicture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = join(here, 'fixtures', 'name-window');
const FIXTURE = join(FIXTURE_ROOT, 'en');
const FIXTURE_RU = join(FIXTURE_ROOT, 'ru');
const spec = JSON.parse(readFileSync(join(FIXTURE, 'spec.json'), 'utf8'));

/** The pixels of a PNG: {width, height, at(x, y) -> [r, g, b]}. */
async function pixels(png) {
  const image = await loadImage(png);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  return { width: image.width, height: image.height, at: (x, y) => [...data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)] };
}
const sameColor = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
/** Every pixel at which `a` and `b` differ: {x, y}[]. */
function differences(a, b) {
  const out = [];
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (!sameColor(a.at(x, y), b.at(x, y))) out.push({ x, y });
  return out;
}
const bounds = (points) => ({ x0: Math.min(...points.map((p) => p.x)), x1: Math.max(...points.map((p) => p.x)), y0: Math.min(...points.map((p) => p.y)), y1: Math.max(...points.map((p) => p.y)) });
const isCaret = (rgb) => rgb[0] === 255 && rgb[1] === 0 && rgb[2] === 0; // the English fixture's caret colour
const isGreen = (rgb) => rgb[0] === 0 && rgb[1] === 255 && rgb[2] === 0; // the Russian fixture's caret colour
const templateOf = (dir, file = 'template.png') => pixels(readFileSync(join(dir, file)));

test('parseSpec: the synthetic specs and the shipped specs of both languages are accepted, and the numbers come out as they are written', () => {
  const parsed = parseSpec(spec);
  assert.deepEqual({ width: parsed.width, height: parsed.height, template: parsed.template, font: parsed.font, x: parsed.x, baselineY: parsed.baselineY, maxWidth: parsed.maxWidth, caret: parsed.caret }, {
    width: 400, height: 300, template: 'template.png', font: '../NotoSans-Regular.ttf', x: 40, baselineY: 160, maxWidth: 300, caret: { color: '#ff0000', width: 2, height: 30, aboveBaseline: 25, gap: 2 },
  });
  for (const lang of LANGUAGES) {
    const shipped = parseSpec(JSON.parse(readFileSync(join(DEFAULT_NAME_WINDOW_DIR, lang, 'spec.json'), 'utf8')));
    assert.equal(shipped.charset, 'A-Za-z0-9_', `${lang}: the server's name rule`);
    assert.ok(shipped.maxChars >= 16, `${lang}: a name of the server's longest length fits the spec`);
    assert.equal(shipped.font, '../NotoSans-Regular.ttf', `${lang}: the open font is shared, named relative to the spec's folder`);
  }
});

test('parseSpec: one error lists every problem; a font that is not a relative path, a template outside the folder, a colour that is not #rrggbb, an unknown alignment and a bad charset are refused', () => {
  const broken = (patch) => { const s = structuredClone(spec); patch(s); return s; };
  assert.throws(() => parseSpec({}), /image: missing.*text: missing.*caret: missing/);
  assert.throws(() => parseSpec(null), /image: missing/);
  // the font is a path relative to the spec's folder: the plain name, the shared one level up and a subfolder are fine
  for (const font of ['NotoSans-Regular.ttf', '../NotoSans-Regular.ttf', 'fonts/NotoSans-Regular.ttf', '../../shared-fonts/x.otf']) assert.equal(parseSpec(broken((s) => { s.text.font = font; })).font, font, font);
  const cases = [
    [(s) => { s.text.font = '/etc/fonts/x.ttf'; }, /text\.font: must be a path relative to the folder of spec\.json/],
    [(s) => { s.text.font = 'C:/Windows/Fonts/x.ttf'; }, /text\.font: must be a path relative/],
    [(s) => { s.text.font = 'https://example.test/x.ttf'; }, /text\.font: must be a path relative/],
    [(s) => { s.text.font = 'sub\\font.ttf'; }, /text\.font/],
    [(s) => { s.text.font = ''; }, /text\.font/],
    [(s) => { s.text.font = 7; }, /text\.font/],
    [(s) => { s.image.template = '/etc/passwd'; }, /image\.template: must be a file name/],
    [(s) => { s.image.template = '../template.png'; }, /image\.template: must be a file name/],
    [(s) => { s.text.color = 'white'; }, /text\.color: must be #rrggbb/],
    [(s) => { s.caret.color = '#fff'; }, /caret\.color: must be #rrggbb/],
    [(s) => { s.text.align = 'center'; }, /text\.align: only "left"/],
    [(s) => { s.text.minSizePx = 99; }, /minSizePx is bigger than text\.sizePx/],
    [(s) => { s.text.charset = 'A-Z\\]'; }, /text\.charset/],
    [(s) => { s.text.charset = ''; }, /text\.charset/],
    [(s) => { s.text.maxChars = 0; }, /text\.maxChars/],
    [(s) => { s.text.x = 'left'; }, /text\.x: must be a number/],
    [(s) => { s.image.width = 10.5; }, /image\.width: must be a whole number/],
    [(s) => { delete s.caret.gap; }, /caret\.gap/],
  ];
  for (const [patch, pattern] of cases) assert.throws(() => parseSpec(broken(patch)), pattern, String(pattern));
  assert.throws(() => parseSpec(broken((s) => { s.text.color = 'x'; s.caret.width = -1; })), /text\.color.*caret\.width/s, 'both problems in one message');
});

test('loadNamePicture: a missing spec, a template of another size, a missing or broken font (also the shared one) are refused with a plain reason', async () => {
  // One scratch copy of the fixture per case: on Windows a font that was loaded stays mapped, so a folder is never reused after a load.
  const scratch = (patch) => {
    const root = mkdtempSync(join(tmpdir(), 'name-window-test-'));
    cpSync(FIXTURE_ROOT, root, { recursive: true });
    patch(root);
    return root;
  };
  const roots = [];
  const refused = async (patch, pattern) => {
    const root = scratch(patch);
    roots.push(root);
    await assert.rejects(loadNamePicture({ dir: join(root, 'en') }), pattern);
  };
  try {
    await assert.rejects(loadNamePicture({ dir: join(tmpdir(), 'name-window-nowhere') }), /spec\.json: ENOENT/);
    await refused((root) => writeFileSync(join(root, 'en', 'spec.json'), JSON.stringify({ ...spec, image: { ...spec.image, width: 401 } })), /template\.png is 400x300, the spec says 401x300/);
    await refused((root) => writeFileSync(join(root, 'NotoSans-Regular.ttf'), 'this is not a font'), /font \.\.\/NotoSans-Regular\.ttf could not be loaded/);
    await refused((root) => rmSync(join(root, 'NotoSans-Regular.ttf')), /font \.\.\/NotoSans-Regular\.ttf could not be loaded/);
    await refused((root) => writeFileSync(join(root, 'en', 'spec.json'), JSON.stringify({ ...spec, text: { ...spec.text, font: 'Missing.ttf' } })), /font Missing\.ttf could not be loaded/);
    await refused((root) => rmSync(join(root, 'en', 'template.png')), /ENOENT/);
    await refused((root) => writeFileSync(join(root, 'en', 'spec.json'), '{ not json'), /spec\.json/);
    await refused((root) => writeFileSync(join(root, 'en', 'spec.json'), JSON.stringify({ ...spec, text: { ...spec.text, color: 'white' } })), /text\.color: must be #rrggbb/);
  } finally {
    for (const root of roots) { try { rmSync(root, { recursive: true, force: true }); } catch { /* temp folder; the OS cleans it */ } }
  }
});

test('the font path is relative to the spec\'s own folder: the font next to the spec (a plain name) works too, and a path that climbs to the shared font works from a deeper folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'name-window-font-'));
  try {
    cpSync(FIXTURE_ROOT, root, { recursive: true });
    // beside the spec
    cpSync(join(FIXTURE_ROOT, 'NotoSans-Regular.ttf'), join(root, 'en', 'Local.ttf'));
    writeFileSync(join(root, 'en', 'spec.json'), JSON.stringify({ ...spec, text: { ...spec.text, font: 'Local.ttf' } }));
    assert.ok((await (await loadNamePicture({ dir: join(root, 'en') })).render('Aldric')).length > 100, 'a font in the spec\'s folder');
    // two levels down: ../../NotoSans-Regular.ttf
    cpSync(join(root, 'ru'), join(root, 'deeper', 'xx'), { recursive: true });
    writeFileSync(join(root, 'deeper', 'xx', 'spec.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(FIXTURE_RU, 'spec.json'), 'utf8')), text: { ...JSON.parse(readFileSync(join(FIXTURE_RU, 'spec.json'), 'utf8')).text, font: '../../NotoSans-Regular.ttf' } }));
    assert.ok((await (await loadNamePicture({ dir: join(root, 'deeper', 'xx') })).render('Aldric')).length > 100, 'a font two folders up');
  } finally {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* temp folder; the OS cleans it */ }
  }
});

test('loadNamePictures: one renderer per language folder, each with its own size and colours, sharing one font; a missing or broken language is left out with one log line', async () => {
  const logs = [];
  const pictures = await loadNamePictures({ dir: FIXTURE_ROOT, log: (l) => logs.push(l) });
  assert.deepEqual(Object.keys(pictures).sort(), ['en', 'ru']);
  assert.deepEqual(logs, []);
  assert.deepEqual([pictures.en.width, pictures.en.height], [400, 300]);
  assert.deepEqual([pictures.ru.width, pictures.ru.height], [420, 300], 'the Russian window has its own template');
  const en = await pixels(await pictures.en.render('Aldric'));
  const ru = await pixels(await pictures.ru.render('Aldric'));
  assert.deepEqual([en.width, ru.width], [400, 420]);
  const enChanged = differences(await templateOf(FIXTURE), en);
  const ruChanged = differences(await templateOf(FIXTURE_RU), ru);
  assert.equal(enChanged.filter(({ x, y }) => isCaret(en.at(x, y))).length, 60, 'the English caret is red');
  assert.equal(ruChanged.filter(({ x, y }) => isGreen(ru.at(x, y))).length, 60, 'the Russian caret is green');
  assert.ok(ruChanged.some(({ x, y }) => sameColor(ru.at(x, y), [255, 238, 0])), 'the Russian text colour of its own spec');

  // a language folder that is missing or broken: the others still load, and the log says which and why
  const root = mkdtempSync(join(tmpdir(), 'name-window-langs-'));
  try {
    cpSync(FIXTURE_ROOT, root, { recursive: true });
    rmSync(join(root, 'ru', 'template.png'));
    const lines = [];
    const partial = await loadNamePictures({ dir: root, log: (l) => lines.push(l) });
    assert.deepEqual(Object.keys(partial), ['en']);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^name picture ru off \(.*ENOENT/);
    assert.deepEqual(Object.keys(await loadNamePictures({ dir: join(root, 'nowhere') })), [], 'no folder at all: no pictures, no throw');
  } finally {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* temp folder; the OS cleans it */ }
  }
});

test('render: the name is typed into the field left aligned, a caret of the spec\'s size follows it, and nothing else of the template changes', async () => {
  const picture = await loadNamePicture({ dir: FIXTURE });
  assert.deepEqual([picture.width, picture.height], [400, 300]);
  const template = await templateOf(FIXTURE);
  const png = await picture.render('Aldric');
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
  const out = await pixels(png);
  assert.deepEqual([out.width, out.height], [400, 300], 'the size of the template: the picture and the GIF swap in one message');

  const changed = differences(template, out);
  assert.ok(changed.length > 100, 'something was drawn');
  const { x0, x1, y0, y1 } = bounds(changed);
  assert.ok(x0 >= spec.text.x - 1 && x1 <= spec.text.x + spec.text.maxWidth + spec.caret.gap + spec.caret.width, `changed columns ${x0}..${x1} stay in the text row`);
  assert.ok(y0 >= spec.text.baselineY - spec.caret.aboveBaseline && y1 <= spec.text.baselineY + 12, `changed rows ${y0}..${y1} stay around the baseline`);

  // the caret: pure red, exactly width x height, top at baseline - aboveBaseline, no antialiasing
  const caret = changed.filter(({ x, y }) => isCaret(out.at(x, y)));
  assert.equal(caret.length, spec.caret.width * spec.caret.height, 'a plain rectangle');
  const c = bounds(caret);
  assert.deepEqual([c.x1 - c.x0 + 1, c.y1 - c.y0 + 1], [spec.caret.width, spec.caret.height]);
  assert.equal(c.y0, spec.text.baselineY - spec.caret.aboveBaseline);

  // the text: left aligned at text.x, and the caret sits just right of its last pixel
  const text = changed.filter(({ x, y }) => !isCaret(out.at(x, y)));
  const t = bounds(text);
  assert.ok(t.x0 >= spec.text.x && t.x0 <= spec.text.x + 6, `the name starts at x ${t.x0}`);
  assert.ok(c.x0 > t.x1 && c.x0 - t.x1 <= spec.caret.gap + 8, `caret at ${c.x0}, name ends at ${t.x1}`);
  assert.ok(text.some(({ x, y }) => sameColor(out.at(x, y), [255, 255, 255])), 'the spec\'s text colour');
  assert.ok(t.y1 <= spec.text.baselineY + 12 && t.y0 >= spec.text.baselineY - 40, 'the letters stand on the baseline');
});

test('render: a longer name moves the caret right, a very long one shrinks to fit the width of the spec, the pictures differ per name and repeat byte for byte', async () => {
  const picture = await loadNamePicture({ dir: FIXTURE });
  const template = await templateOf(FIXTURE);
  const caretOf = async (name) => {
    const out = await pixels(await picture.render(name));
    const found = differences(template, out).filter(({ x, y }) => isCaret(out.at(x, y)));
    return { x: bounds(found).x0, count: found.length, out };
  };
  const short = await caretOf('Al');
  const long = await caretOf('Aldric_The_Bold');
  assert.ok(long.x > short.x + 50, `caret of a long name ${long.x}, of a short one ${short.x}`);

  const widest = await caretOf('WWWWWWWWWWWWWWWW'); // 16 W do not fit 300 px at 32 px: the size shrinks
  const inRow = differences(template, widest.out);
  assert.ok(bounds(inRow).x1 <= spec.text.x + spec.text.maxWidth + spec.caret.gap + spec.caret.width, 'the long name and its caret stay in the room of the spec');
  assert.equal(widest.count, spec.caret.width * spec.caret.height, 'the caret is the same rectangle');

  assert.ok(!(await picture.render('Aldric')).equals(await picture.render('Bobby')), 'a picture per name');
  const again = await (await loadNamePicture({ dir: FIXTURE })).render('Aldric');
  assert.ok(again.equals(await picture.render('Aldric')), 'the same name, the same bytes, even from another renderer');
});

test('render: only what the font has and the server allows is drawn (letters, digits, underscore, at most maxChars); anything else is refused, never drawn as boxes', async () => {
  const picture = await loadNamePicture({ dir: FIXTURE });
  for (const name of ['', 'x'.repeat(17), 'Ivanиch', 'ё', 'two words', 'dash-name', 'dot.name', ' Maksim', 'Maksim\n', '<b>', 5, null, undefined, {}, ['Maksim']]) {
    await assert.rejects(picture.render(name), /the name cannot be drawn/, JSON.stringify(name));
    assert.equal(picture.canDraw(name), false);
  }
  for (const name of ['Maksim', 'A', 'a_1', '0', 'x'.repeat(16), '_____', 'Thor_9']) {
    assert.equal(picture.canDraw(name), true, name);
    assert.ok((await picture.render(name)).length > 100, name);
  }
});

test('render: a name is drawn once (the same Buffer comes back), the cache is bounded, and an evicted name is drawn again with the same bytes', async () => {
  const picture = await loadNamePicture({ dir: FIXTURE });
  const first = await picture.render('Maksimor');
  assert.equal(await picture.render('Maksimor'), first, 'the same object: not drawn again');
  const [a, b] = await Promise.all([picture.render('Parallel'), picture.render('Parallel')]);
  assert.equal(a, b, 'two requests at once share one drawing');
  for (let i = 0; i < NAME_PICTURE_CACHE_SIZE; i++) await picture.render(`Other${i}`);
  const redrawn = await picture.render('Maksimor');
  assert.notEqual(redrawn, first, 'dropped from the cache once NAME_PICTURE_CACHE_SIZE other names came');
  assert.ok(redrawn.equals(first), 'and the same picture');
  const recent = await picture.render(`Other${NAME_PICTURE_CACHE_SIZE - 1}`);
  assert.equal(await picture.render(`Other${NAME_PICTURE_CACHE_SIZE - 1}`), recent, 'a recent one is still cached');
});

test('the shipped name windows (shared/bot/assets/name-window/en and ru): each loads, its GIF has the picture\'s size, and a short and a very long name change only the name field', async () => {
  const pictures = await loadNamePictures(); // the default folder: what bot.mjs and the image use
  assert.deepEqual(Object.keys(pictures).sort(), [...LANGUAGES].sort(), 'both languages load');
  for (const lang of LANGUAGES) {
    const dir = join(DEFAULT_NAME_WINDOW_DIR, lang);
    const shipped = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8'));
    const picture = pictures[lang];
    assert.deepEqual([picture.width, picture.height], [shipped.image.width, shipped.image.height], lang);
    const gif = readFileSync(startGifPath(lang));
    assert.equal(gif.subarray(0, 6).toString('latin1'), 'GIF89a', lang);
    assert.deepEqual([gif.readUInt16LE(6), gif.readUInt16LE(8)], [shipped.image.width, shipped.image.height], `${lang}: the animation and the picture have one size: one message swaps one for the other`);
    assert.ok(gif.length <= 500 * 1024, `${lang}: the GIF is ${gif.length} bytes`);
    const template = await templateOf(dir, shipped.image.template);
    const field = shipped.field;
    for (const name of ['Aldric', 'Maksimor', 'WWWWWWWWWWWWWWWW', 'i_l_1_I_o_0_Oi_l', '_______________x']) {
      const out = await pixels(await picture.render(name));
      const { x0, x1, y0, y1 } = bounds(differences(template, out));
      assert.ok(x0 >= field.x && x1 < field.x + field.width && y0 >= field.y && y1 < field.y + field.height, `${lang} ${name}: changed ${x0},${y0}..${x1},${y1} must stay inside the field ${field.x},${field.y} ${field.width}x${field.height}`);
      assert.ok(x1 <= shipped.text.x + shipped.text.maxWidth + shipped.caret.gap + shipped.caret.width, `${lang} ${name}: stays within the text width`);
    }
  }
});
