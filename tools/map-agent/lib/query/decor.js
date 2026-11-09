// query `decor`: the decor types an agent may place (groups -> types -> label, description, base colour, what they block, footprint size), the rules of the
// decor system in a few lines, and how this map uses them. Reads the PUBLIC registry only (lib/decor/registry.js).

import { asciiSafe } from '../kernel/diagnostics.js';
import './codes.js';
import { readQueryRegistry } from './registryRead.js';
import { DecorRegistryError, resolveDecorRegistry, DECOR_SCALE_MIN, DECOR_SCALE_MAX } from '../decor/registry.js';

/** The rules of the decor system in a few lines: part of the answer, so an agent never has to look them up. */
export const DECOR_NOTES = Object.freeze([
  'A decor type is a billboard prop (a bush, a haystack, a sign ...). Its "color" is the base colour of its picture; "blocks" says what it does to walking and to shots; "footprint" is the ground it occupies around its foot point (size in world units, before the scale of the object).',
  'Place props with decor.add (one, a list of points, or a line along a path) or with a decor template of scatter (random positions with clearances). Change them with shape.set { type, color, scale, flip, passable, shootThrough }; select them with { "kind": "decor", "has": { "type": "..." } }.',
  'A prop may carry the colour it should have: the game tints its picture towards it (up to a factor of 2 per channel away from the base colour; farther is clamped). Without a colour it keeps the base colour. scale (' + `${DECOR_SCALE_MIN} to ${DECOR_SCALE_MAX}` + ') scales the picture and the footprint; flip mirrors it.',
  'A prop that blocks walking is a hole in the navmesh: keep the minimum corridor (75) around it, and do not stand it on Spawn, a Home or inside a camp zone. Walk-through props (bushes ...) may stand anywhere on dry ground.',
]);

/** "walk-through" / "blocks walking, shots pass" / "blocks walking and shots" / "walk-through, blocks shots": what the flags of a type mean. */
function blocksWords({ passable, shootThrough }) {
  if (passable && shootThrough) return 'walk-through, shots pass';
  if (!passable && shootThrough) return 'blocks walking, shots pass';
  if (!passable && !shootThrough) return 'blocks walking and shots';
  return 'walk-through, blocks shots';
}

/** The footprint as a size an agent can reason with: full width x depth in world units. */
const sizeOf = (f) => (f.shape === 'ellipse' ? { shape: 'ellipse', width: 2 * f.rx, depth: 2 * f.ry } : { shape: 'rect', width: f.w, depth: f.h });

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ registry?: import('../decor/registry.js').DecorRegistry|string|null }} [args]
 *   `registry`: the registry, or the file to read it from (default: the registry file in its default place)
 * @throws {AgentError} QRY-006 when the registry cannot be read
 */
export function decor(ctx, { registry: source } = {}) {
  const registry = readQueryRegistry(() => resolveDecorRegistry(source), {
    ErrorClass: DecorRegistryError,
    code: 'QRY-006',
    fileName: 'decor_registry.json',
    hint: 'the toolkit reads <shared dir>/decor_registry.json (version 1: groups -> types -> label, description, colour, flags, footprint) or the file in env MAP_AGENT_DECOR',
  });

  // how this map uses them
  const used = new Map();
  for (const d of ctx.model.decor) used.set(d.type, (used.get(d.type) ?? 0) + 1);
  const unknown = [...used.entries()].filter(([id]) => !registry.has(id)).map(([type, objects]) => ({ type, objects })).sort((a, b) => (a.type < b.type ? -1 : 1));

  const groups = registry.groups.map((g) => ({
    id: g.id,
    label: g.label,
    types: registry.types
      .filter((t) => t.group === g.id)
      .map((t) => ({
        id: t.id,
        label: t.label,
        description: t.description,
        color: t.color,
        passable: t.passable,
        shootThrough: t.shootThrough,
        blocks: blocksWords(t),
        footprint: sizeOf(t.footprint),
        here: used.get(t.id) ?? 0,
      })),
  }));
  return {
    file: asciiSafe(registry.source),
    version: registry.version,
    counts: { groups: groups.length, types: registry.types.length },
    groups,
    // the same as a compact list: "farm > haystack  Haystack  #c8a24a  blocks walking and shots  ellipse 64x32  (3 here)  Tall stack of hay ..."
    lines: groups.flatMap((g) => g.types.map((t) => `${g.id} > ${t.id}  ${t.label}  ${t.color}  ${t.blocks}  ${t.footprint.shape} ${t.footprint.width}x${t.footprint.depth}${t.here > 0 ? `  (${t.here} here)` : ''}  ${t.description}`)),
    notes: [...DECOR_NOTES],
    usage: {
      decor: ctx.model.decor.length,
      stopWalking: registry.types.length > 0 ? ctx.model.decor.filter((d) => registry.has(d.type) && !(typeof d.passable === 'boolean' ? d.passable : registry.get(d.type).passable)).length : 0,
      unknown,
    },
  };
}
