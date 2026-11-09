// The look knowledge table (lib/kernel/look.js) is a mirror of the CLIENT: the default heights and the kind classes of
// clientGodot/src/world/object_zones.gd. The client is the truth; this test reads the .gd file and fails when the table drifts from it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { HEIGHT_BY_KIND, HEIGHT_BY_CLASS, KIND_CLASSES, LOOK_KINDS, defaultHeightCm, kindClass, MAX_HEIGHT_CM, DEPTH_RANGE, LOOK_IDS, effectiveLook } from '../lib/kernel/look.js';
import { clientLook } from '../lib/bake/hash.js';

const GD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'clientGodot', 'src', 'world', 'object_zones.gd');
const SRC = fs.readFileSync(GD, 'utf8').replace(/\r\n/g, '\n');

/** The body of `const NAME := { ... }` (the dictionary may continue on indented lines). */
function dictBody(name) {
  const m = SRC.match(new RegExp(`const ${name} := \\{([\\s\\S]*?)\\}\\n`));
  if (!m) throw new Error(`const ${name} not found in object_zones.gd`);
  return m[1];
}

/** The class constants `const WALL := "wall"`: the name of each class constant. */
function classConstants() {
  const out = {};
  for (const m of SRC.matchAll(/^const ([A-Z]+) := "([a-z]+)"$/gm)) out[m[1]] = m[2];
  return out;
}

const CONSTS = classConstants();
/** The client's classes by word (the words of CLASS_OF_KIND; every other word is a building). The client has a class of its own for a fence; the toolkit counts it as a wall (it stops walking alike). */
const clientClassOfWord = () => Object.fromEntries([...dictBody('CLASS_OF_KIND').matchAll(/"([a-z]+)"\s*:\s*([A-Z]+)/g)].map((m) => [m[1], CONSTS[m[2]]]));
/** The default height of each client class: DEFAULTS[CLASS] = {..."height": n...}. */
const clientHeightOfClass = () => Object.fromEntries([...dictBody('DEFAULTS').matchAll(/([A-Z]+)\s*:\s*\{[^}]*"height":\s*(\d+)/g)].map((m) => [CONSTS[m[1]], Number(m[2])]));

describe('the look table mirrors the client (object_zones.gd)', () => {
  it('HEIGHT_BY_KIND: every word gets the height the client gives its class', () => {
    const cls = clientClassOfWord();
    const heights = clientHeightOfClass();
    expect(Object.keys(heights).length).toBeGreaterThan(5);
    for (const [word, h] of Object.entries(HEIGHT_BY_KIND)) expect(heights[cls[word] ?? 'building'], word).toBe(h);
  });

  it('HEIGHT_BY_CLASS: the same heights per class', () => {
    const heights = clientHeightOfClass();
    for (const [c, h] of Object.entries(HEIGHT_BY_CLASS)) expect(heights[c], c).toBe(h);
  });

  it('KIND_CLASSES: the same words fall into the same classes (a fence counts as a wall here; every other word is a building)', () => {
    const parsed = clientClassOfWord();
    expect(Object.keys(parsed).length).toBeGreaterThan(5);
    const norm = Object.fromEntries(Object.entries(parsed).map(([w, c]) => [w, c === 'fence' ? 'wall' : c]));
    expect(KIND_CLASSES).toEqual(norm);
    expect(SRC).toMatch(/CLASS_OF_KIND\.get\(kind\.to_lower\(\), BUILDING\)/);
  });

  it('defaultHeightCm agrees with the client function default_height for every word of the tables', () => {
    for (const [word, h] of Object.entries(HEIGHT_BY_KIND)) expect(defaultHeightCm(word), word).toBe(h);
    expect(defaultHeightCm('Building')).toBe(500);
    expect(defaultHeightCm('Wall')).toBe(350);
    expect(defaultHeightCm('Fence')).toBe(120);
    expect(defaultHeightCm('Rock')).toBe(400);
    expect(defaultHeightCm('Cliff')).toBe(600);
    expect(defaultHeightCm('Gatehouse')).toBe(500); // an unknown kind is a building
    expect(defaultHeightCm(undefined)).toBe(500);
    for (const k of ['Hole', 'hole', 'Room', 'Courtyard']) expect(defaultHeightCm(k), k).toBe(0); // a cut and the floors have none
    expect(kindClass('FENCE')).toBe('wall');
    expect(kindClass('Hole')).toBe('hole');
  });

  it('the Hole class exists in the client, and the limits are the documented numbers', () => {
    expect(CONSTS.HOLE).toBe('hole');
    expect(LOOK_KINDS).toEqual(['Building', 'Wall', 'Fence', 'Rock', 'Cliff', 'Hole']);
    expect(MAX_HEIGHT_CM).toBe(5000);
    expect(DEPTH_RANGE).toEqual({ min: -2000, max: 2000 });
    expect(LOOK_IDS).toEqual(['parchment']);
  });

});

describe('the one look: a map without a `look` is parchment (R5)', () => {
  it('effectiveLook: absent, empty, not a string and the stale `default` are parchment; any other name is kept (and is not baked)', () => {
    for (const v of [undefined, null, '', 'default', 3, {}]) expect(effectiveLook(v), String(v)).toBe('parchment');
    expect(effectiveLook('parchment')).toBe('parchment');
    expect(effectiveLook('sepia')).toBe('sepia');
  });

  it('clientLook reads it from a compiled client file text; a text that is no JSON object has none', () => {
    expect(clientLook('{"mapId":"m"}')).toBe('parchment');
    expect(clientLook('{"look":"default"}')).toBe('parchment');
    expect(clientLook('{"look":"sepia"}')).toBe('sepia');
    for (const text of ['not json', '[]', 'null', '3']) expect(clientLook(text), text).toBe('');
  });
});
