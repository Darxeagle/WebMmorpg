// Territory spec strings.
//
//   rect:WxH              axis-aligned rectangle centred on (0,0)         rect:4000x4000
//   rect:WxH@cx,cy        ... centred on (cx,cy)                          rect:3000x2000@500,-250
//   blob:WxH:seed=N       deterministic organic irregular polygon         blob:4000x4000:seed=7
//   blob:WxH:seed=N@cx,cy ... centred on (cx,cy)
//   polygon:<file>        points from a JSON file (relative to the cwd)   polygon:shapes/outline.json
//
// W and H are whole numbers (world units, 1 unit = 1 editor px). This module only PARSES; building the polygons
// is Territory.fromSpec.

import { AgentError } from '../kernel/errors.js';

export const MAX_TERRITORY_SIZE = 200000;

/**
 * @typedef {{ kind: 'rect', width: number, height: number, cx: number, cy: number }
 *   | { kind: 'blob', width: number, height: number, seed: number, cx: number, cy: number }
 *   | { kind: 'polygon', file: string }} ParsedSpec
 */

const GRAMMAR = 'expected rect:WxH[@cx,cy], blob:WxH:seed=N[@cx,cy] or polygon:<file>';

function bad(spec, why) {
  return new AgentError('TERR-001', `invalid territory spec ${JSON.stringify(spec)}: ${why}`, {
    where: { kind: 'param', name: 'territory' },
    hint: 'examples: rect:4000x4000   rect:3000x2000@500,-250   blob:4000x4000:seed=7   polygon:outline.json',
  });
}

function checkSize(width, height, min) {
  if (!(width >= min) || !(height >= min) || width > MAX_TERRITORY_SIZE || height > MAX_TERRITORY_SIZE) {
    throw new AgentError('TERR-006', `territory size ${width}x${height} out of range (each side ${min}..${MAX_TERRITORY_SIZE})`, {
      where: { kind: 'param', name: 'territory' },
    });
  }
}

/**
 * Parses a territory spec string.
 * @param {string} spec
 * @returns {ParsedSpec}
 * @throws {AgentError} TERR-001 (syntax) / TERR-006 (size)
 */
export function parseTerritorySpec(spec) {
  if (typeof spec !== 'string' || spec.trim() === '') throw bad(spec, GRAMMAR);
  const text = spec.trim();
  const colon = text.indexOf(':');
  const head = colon < 0 ? text : text.slice(0, colon);
  const rest = colon < 0 ? '' : text.slice(colon + 1);

  if (head === 'polygon') {
    if (rest === '') throw bad(spec, 'polygon: needs a file path');
    return { kind: 'polygon', file: rest };
  }

  if (head === 'rect' || head === 'blob') {
    const centre = /^(.*?)(?:@(-?\d+),(-?\d+))?$/.exec(rest);
    const body = centre[1];
    const cx = centre[2] === undefined ? 0 : Number(centre[2]);
    const cy = centre[3] === undefined ? 0 : Number(centre[3]);
    if (head === 'rect') {
      const m = /^(\d+)[xX](\d+)$/.exec(body);
      if (!m) throw bad(spec, 'rect needs WxH with whole numbers, e.g. rect:4000x4000');
      const width = Number(m[1]), height = Number(m[2]);
      checkSize(width, height, 1);
      return { kind: 'rect', width, height, cx, cy };
    }
    const m = /^(\d+)[xX](\d+):seed=(\d+)$/.exec(body);
    if (!m) throw bad(spec, 'blob needs WxH:seed=N with whole numbers, e.g. blob:4000x4000:seed=7');
    const width = Number(m[1]), height = Number(m[2]), seed = Number(m[3]);
    if (!Number.isSafeInteger(seed) || seed > 4294967295) throw bad(spec, 'seed must be an integer in 0..4294967295');
    checkSize(width, height, 100);
    return { kind: 'blob', width, height, seed, cx, cy };
  }

  throw bad(spec, GRAMMAR);
}
