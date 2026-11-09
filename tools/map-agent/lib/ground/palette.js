// The PUBLIC ground palette: the named colours a designer may pick for a ground colour zone.
//
//   shared/maps/ground_palette.json   { "version": 1, "colors": [ { "id", "label", "color", "note", "feather", "edge", "height"?, "shade" } ], "note": "..." }
//
// A ground zone is a polygon and a colour, nothing else (no materials, no textures). The palette is documentation/data for designers and tools: a flat,
// ordered list of colours with a short note on what each is for, the recommended watercolour edge of the colour (`feather` in px 0..255, `edge` strength
// 0..1.2: the numbers a zone of that colour gets in the client when it carries none of its own), an optional recommended relief `height` in cm (-2000..2000: a raised rock
// or cliff colour is positive, water or a sunken colour negative; absent = the colour is laid at ground level) and a line of `shade` advice. The three edge fields are
// REQUIRED in the shipped file but this reader accepts an entry without them and reports them as absent (null); `height` is optional even there; a value that is there but wrong is a problem
// of the file. The file's top-level `note` explains the defaults (the Palette's `note`). Nothing validates a zone colour against the palette (any hex colour
// is allowed) and the game client never reads the file. This module is the only reader of that file in the toolkit; it copies exactly the public fields
// of an entry (id, label, color, note, feather, edge, height, shade) and the top-level note, so nothing else a file might carry can reach tool output or the docs.
//
// Where the file is looked for, first hit wins (the plumbing is lib/kernel/registryFile.js):
//   1. env MAP_AGENT_PALETTE                      an explicit file (tests, a scratch palette)
//   2. <shared dir>/ground_palette.json           the --shared / MAP_AGENT_SHARED dir, when the file is there
//   3. <repo>/shared/maps/ground_palette.json     the default
//
// A problem with the file is a PaletteError; the `query palette` command turns it into QRY-005.

import { DEFAULT_SHARED_DIR } from '../doc/paths.js';
import { isHexColor, parseColor, toHex } from '../kernel/color.js';
import { makeRegistryFile, listIds } from '../kernel/registryFile.js';
import { RegistryFileError, ID_PATTERN, MAX_PROBLEMS, GROUND_FEATHER_MIN, GROUND_FEATHER_MAX, GROUND_EDGE_MIN, GROUND_EDGE_MAX, isGroundFeather, isGroundEdge, GROUND_HEIGHT_MIN, GROUND_HEIGHT_MAX, isGroundHeight } from '../bridge/editorBridge.js';

export { listIds };

export const PALETTE_FILE_NAME = 'ground_palette.json';
export const ENV_PALETTE = 'MAP_AGENT_PALETTE';
export const PALETTE_VERSION = 1;

const LAYOUT = `{ "version": ${PALETTE_VERSION}, "colors": [ { "id", "label", "color", "note", "feather", "edge", "height"?, "shade" } ] }`;

/** A palette file that is missing, unreadable or not a valid version 1 palette. `reason`: 'missing' | 'unreadable' | 'invalid'. */
export class PaletteError extends RegistryFileError {
  /** @param {string} message @param {{ reason: 'missing'|'unreadable'|'invalid', file?: string }} info */
  constructor(message, info) {
    super(message, info);
    this.name = 'PaletteError';
  }
}

/**
 * @typedef {object} PaletteColor
 * @property {string} id
 * @property {string} label
 * @property {string} color "#rrggbb", lower case
 * @property {string} note what the colour is for
 * @property {number|null} feather the recommended softness of the watercolour edge in px (0..255), null when the file gives none
 * @property {number|null} edge the recommended strength of the dark edge pigment (0..1.2), null when the file gives none
 * @property {number|null} height the recommended relief of the colour in cm (-2000..2000; > 0 raised, < 0 sunken), null when the file gives none (lay it at ground level)
 * @property {string|null} shade advice in words on how to lay the colour, null when the file gives none
 */

export class Palette {
  /**
   * Use parsePalette / loadPalette; the constructor trusts its (already validated) input.
   * @param {PaletteColor[]} colors
   * @param {string} [source] file the palette was read from (messages only)
   * @param {string|null} [note] the top-level note of the file: what the optional per-zone feather / edge / height / order are and how the defaults come about (null: none)
   */
  constructor(colors, source = '', note = null) {
    this.version = PALETTE_VERSION;
    this.source = source;
    this.note = note;
    /** @type {PaletteColor[]} every colour, in file order */
    this.colors = colors.map((c) => ({ id: c.id, label: c.label, color: c.color, note: c.note, feather: c.feather ?? null, edge: c.edge ?? null, height: c.height ?? null, shade: c.shade ?? null }));
    this._byId = new Map(this.colors.map((c) => [c.id, c]));
  }

  /** @returns {PaletteColor|undefined} */
  get(id) {
    return this._byId.get(id);
  }

  /** Every id, in file order. */
  ids() {
    return this.colors.map((c) => c.id);
  }
}

/**
 * Validates a parsed palette file and returns it as a Palette. Every problem found (up to 8) is listed in the error. Unknown keys are ignored and never copied.
 * @param {unknown} json
 * @param {{ source?: string }} [opts] file name for messages
 * @returns {Palette}
 * @throws {PaletteError} reason 'invalid'
 */
export function parsePalette(json, { source = PALETTE_FILE_NAME } = {}) {
  const problems = [];
  const note = (text) => {
    if (problems.length < MAX_PROBLEMS) problems.push(text);
  };
  const fail = () => {
    throw new PaletteError(`${source}: ${problems.join('; ')}`, { reason: 'invalid', file: source });
  };
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    note(`expected an object ${LAYOUT}`);
    fail();
  }
  if (json.version !== PALETTE_VERSION) {
    note(`unsupported version ${JSON.stringify(json.version)}: expected ${LAYOUT}`);
    fail();
  }
  if (!Array.isArray(json.colors)) {
    note(`colors: expected an array of { id, label, color, note, feather, edge, height?, shade }`);
    fail();
  }
  const seen = new Set();
  const colors = [];
  json.colors.forEach((c, i) => {
    const at = `colors[${i}]`;
    if (c === null || typeof c !== 'object' || Array.isArray(c)) return note(`${at}: expected an object { id, label, color, note, feather, edge, height?, shade }`);
    if (typeof c.id !== 'string' || !ID_PATTERN.test(c.id)) return note(`${at}.id: expected a lower-case id such as "dirt_road", got ${JSON.stringify(c.id)}`);
    if (seen.has(c.id)) return note(`${at}.id: "${c.id}" is listed twice`);
    if (!isHexColor(c.color) || (c.color.length !== 4 && c.color.length !== 7)) return note(`${at}.color: expected a colour like "#6f8a51", got ${JSON.stringify(c.color)}`);
    // the edge tuning is optional here (required in the shipped file): absent = null, but a value that is there must be right
    if (c.feather != null && !isGroundFeather(c.feather)) return note(`${at}.feather: expected a number from ${GROUND_FEATHER_MIN} to ${GROUND_FEATHER_MAX} (px), got ${JSON.stringify(c.feather)}`);
    if (c.edge != null && !isGroundEdge(c.edge)) return note(`${at}.edge: expected a number from ${GROUND_EDGE_MIN} to ${GROUND_EDGE_MAX}, got ${JSON.stringify(c.edge)}`);
    if (c.height != null && !isGroundHeight(c.height)) return note(`${at}.height: expected a number from ${GROUND_HEIGHT_MIN} to ${GROUND_HEIGHT_MAX} (cm), got ${JSON.stringify(c.height)}`);
    if (c.shade != null && typeof c.shade !== 'string') return note(`${at}.shade: expected a string of advice, got ${JSON.stringify(c.shade)}`);
    seen.add(c.id);
    colors.push({
      id: c.id,
      label: typeof c.label === 'string' && c.label.trim() !== '' ? c.label.trim() : c.id,
      color: toHex(parseColor(c.color)).toLowerCase(),
      note: typeof c.note === 'string' ? c.note.trim() : '',
      feather: c.feather ?? null,
      edge: c.edge ?? null,
      height: c.height ?? null,
      shade: typeof c.shade === 'string' && c.shade.trim() !== '' ? c.shade.trim() : null,
    });
  });
  if (json.note !== undefined && typeof json.note !== 'string') note(`note: expected a string, got ${JSON.stringify(json.note)}`);
  if (problems.length > 0) fail();
  return new Palette(colors, source, typeof json.note === 'string' && json.note.trim() !== '' ? json.note.trim() : null);
}

const registryFile = makeRegistryFile({
  fileName: PALETTE_FILE_NAME,
  envName: ENV_PALETTE,
  defaultDir: DEFAULT_SHARED_DIR,
  label: 'ground palette',
  parse: parsePalette,
  ErrorClass: PaletteError,
  RegistryClass: Palette,
});

/**
 * Where the palette is read from: env, then the shared dir of the command, then the repo.
 * @param {{ shared?: string, env?: Record<string, string|undefined>, cwd?: string }} [opts] `shared`: the shared maps dir of the command (--shared)
 * @returns {{ file: string, via: 'env'|'shared'|'repo' }}
 */
export const paletteFilePath = registryFile.pathFor;

/** The palette file of a command context (CommandContext: shared, env, cwd). */
export const paletteFileForContext = registryFile.forContext;

/**
 * Reads and validates the palette file; the same unchanged file is parsed once.
 * @param {string} path absolute path
 * @returns {Palette}
 * @throws {PaletteError} reason 'missing' | 'unreadable' | 'invalid'
 */
export const loadPalette = registryFile.load;

/** Drops every cached palette (tests). */
export const clearPaletteCache = registryFile.clearCache;

/**
 * What a caller may hand over as "the palette": a Palette, a file path, or nothing (the default place).
 * @param {Palette|string|undefined|null} source
 * @param {{ shared?: string, env?: Record<string, string|undefined>, cwd?: string }} [where] used for the default location
 * @returns {Palette}
 * @throws {PaletteError}
 */
export const resolvePalette = registryFile.resolve;
