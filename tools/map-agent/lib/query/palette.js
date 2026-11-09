// query `palette`: the named ground colours an agent may pick for a colour zone (id, label, colour, what it is for) and how this map uses them.
// A ground zone is a polygon and a colour; the palette is a menu, not a rule. Reads the PUBLIC palette file only (lib/ground/palette.js).

import { asciiSafe } from '../kernel/diagnostics.js';
import { hex6 } from '../kernel/color.js';
import './codes.js';
import { readQueryRegistry } from './registryRead.js';
import { isGroundHeight } from '../bridge/editorBridge.js';
import { PaletteError, resolvePalette, PALETTE_FILE_NAME } from '../ground/palette.js';

/** The rules of the ground colour in a few lines: part of the answer, so an agent never has to look them up. */
export const PALETTE_NOTES = Object.freeze([
  'A ground zone is a polygon and a colour. There are no materials, textures or tints: the look is the colour plus the client\'s own noise.',
  'The palette is a menu: use any hex colour you like; pick a listed one when its note fits so that maps stay consistent.',
  'Set the colour with the "color" param of colorZone.add, road.add, road.route, paint.patches, paint.rings and the colorZone templates of scatter, or with shape.set { fields: { color } }.',
  'Every zone has a watercolour edge. Two OPTIONAL numbers tune it: feather (px, 0..255: softness / bleed width, 0 = crisp) and edge (0..1.2: strength of the dark pigment pooled along the edge). Leave them out and the client uses the numbers of the nearest palette colour (the feather / edge listed with each colour here); set them only to override.',
  'Per colour: feather and edge are the recommended values (they are what a zone of that colour gets by default) and shade is advice on how to lay it. Rules of thumb: roads edge about 1.0 and 2-3 stacked washes; paving crisp (feather about 28); meadows soft and wide (feather about 96); forest floors very soft and dark.',
  'Set feather / edge with the same params as the colour on colorZone.add, road.add, road.route, paint.patches (and its accents), paint.rings and the colorZone templates of scatter, or with shape.set { fields: { feather, edge } } (null removes them); settlement ground, plaza, streets, lakes, rivers and camp paint take none: stamp them afterwards with shape.set.',
  'Relief: two more OPTIONAL numbers give a zone height. height (cm, -2000..2000, default 0): > 0 is raised above the ground and casts a shadow on the lower ground to its south-east, < 0 is sunk and is shaded inside on the side towards the light (upper-left). order (integer -1000..1000, default 0) breaks ties between zones of one height. Zones are painted by height, then order, then the order they were added; zones with the same colour, feather, edge, height and order merge into one watercolour region. The ops take them as the params height and zoneOrder (zoneOrder is stored as the zone field order; the op param order is the painter-list slot), shape.set as fields { height, order }. A colour may list a recommended height (a grey cliff +400..+800, the sea -150..-300); the others stay at 0.',
]);


/** An edge strength as a line shows it: a whole number keeps one decimal (1 -> 1.0), anything else is as it is (0.38). */
const edgeText = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ registry?: import('../ground/palette.js').Palette|string|null }} [args]
 *   `registry`: the palette, or the file to read it from (default: the palette file in its default place)
 * @throws {AgentError} QRY-005 when the palette cannot be read
 */
export function palette(ctx, { registry: source } = {}) {
  const pal = readQueryRegistry(() => resolvePalette(source), {
    ErrorClass: PaletteError,
    code: 'QRY-005',
    fileName: PALETTE_FILE_NAME,
    hint: `the toolkit reads <shared dir>/${PALETTE_FILE_NAME} ({ version: 1, colors: [ { id, label, color, note, feather, edge, height?, shade } ], note }) or the file in env MAP_AGENT_PALETTE`,
  });

  // how this map uses them: colour zones and roads that have exactly the colour of an entry
  const byColor = new Map();
  for (const z of ctx.model.colorZones) {
    const c = hex6(z.color);
    if (c !== undefined) byColor.set(c, (byColor.get(c) ?? 0) + 1);
  }
  const colors = pal.colors.map((c) => ({ id: c.id, label: c.label, color: c.color, note: c.note, feather: c.feather, edge: c.edge, height: c.height, shade: c.shade, zones: byColor.get(c.color) ?? 0 }));
  const withRelief = ctx.model.colorZones.filter((z) => isGroundHeight(z.height) && z.height !== 0).length; // zones with a non-zero height (relief)
  const inPalette = colors.reduce((n, c) => n + c.zones, 0);
  return {
    file: asciiSafe(pal.source),
    version: pal.version,
    counts: { colors: colors.length },
    colors,
    // the same as a compact list: "dirt_road  Dirt road  #c19667  feather 56  edge 1.0  light brown: roads and paths  (3 zones here)" (feather / edge / height only when the palette gives them; the shade advice is in `colors`)
    lines: colors.map((c) => `${c.id}  ${c.label}  ${c.color}${c.feather !== null ? `  feather ${c.feather}` : ''}${c.edge !== null ? `  edge ${edgeText(c.edge)}` : ''}${c.height !== null ? `  height ${c.height}` : ''}${c.note ? `  ${c.note}` : ''}${c.zones > 0 ? `  (${c.zones} zone${c.zones === 1 ? '' : 's'} here)` : ''}`),
    // what the file says about the optional per-zone feather / edge / height / order and the defaults (null: the file has no note)
    defaultsNote: pal.note,
    notes: [...PALETTE_NOTES],
    usage: { colorZones: ctx.model.colorZones.length, withPaletteColor: inPalette, otherColor: ctx.model.colorZones.length - inPalette, withRelief },
  };
}
