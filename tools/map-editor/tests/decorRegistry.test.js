import { describe, it, expect } from 'vitest';
import { parseDecorRegistry, DecorRegistry, DecorRegistryError, DECOR_DESCRIPTION_MAX } from '../src/model/decorRegistry.js';
import { registryJson, testRegistry } from './decorFixtures.js';

const withType = (patch) => {
  const json = registryJson();
  Object.assign(json.groups[0].types[0], patch);
  return json;
};
const problemOf = (json) => {
  try {
    parseDecorRegistry(json, { source: 'reg.json' });
  } catch (err) {
    expect(err).toBeInstanceOf(DecorRegistryError);
    expect(err.reason).toBe('invalid');
    return err.message;
  }
  return null;
};

describe('parseDecorRegistry', () => {
  it('reads groups -> types and keeps the file order', () => {
    const reg = testRegistry();
    expect(reg).toBeInstanceOf(DecorRegistry);
    expect(reg.version).toBe(1);
    expect(reg.groups.map((g) => g.id)).toEqual(['bush', 'farm', 'sign', 'firewood']);
    expect(reg.ids()).toEqual(['bush', 'haystack', 'hay_bales', 'signpost', 'signboard', 'woodpile', 'log_pile']);
    expect(reg.get('haystack')).toMatchObject({ id: 'haystack', group: 'farm', groupLabel: 'Farm', color: '#c8a24a', passable: false, shootThrough: false, footprint: { shape: 'ellipse', rx: 32, ry: 16 } });
    expect(reg.has('bush')).toBe(true);
    expect(reg.has('oak')).toBe(false);
  });

  it('exposes the compile table: id -> { passable, shootThrough, footprint }', () => {
    const table = testRegistry().decorTypes;
    expect(table).toBeInstanceOf(Map);
    expect(table.get('signpost')).toMatchObject({ passable: false, shootThrough: true, footprint: { shape: 'ellipse', rx: 6, ry: 5 } });
    expect(table.get('hay_bales').footprint).toEqual({ shape: 'rect', w: 58, h: 42 });
  });

  it('copies the public fields only: nothing else a file carries survives, at any level', () => {
    const json = registryJson();
    json.extra = 1;
    json.groups[0].secret = 'g';
    json.groups[0].types[0].spriteFile = 'bush.png';
    json.groups[0].types[0].footprint.tag = 'x';
    const reg = parseDecorRegistry(json);
    expect(JSON.stringify(reg)).not.toMatch(/spriteFile|secret|extra|"tag"/);
    expect(Object.keys(reg.get('bush')).sort()).toEqual(['color', 'description', 'footprint', 'group', 'groupLabel', 'id', 'label', 'passable', 'shootThrough']);
    expect(Object.keys(reg.get('bush').footprint)).toEqual(['shape', 'rx', 'ry']);
  });

  it('lower-cases a colour and trims labels', () => {
    const reg = parseDecorRegistry(withType({ color: '#5A6741', label: '  Bush  ' }));
    expect(reg.get('bush')).toMatchObject({ color: '#5a6741', label: 'Bush' });
  });

  it('collisionText covers the collision fields only: a new description or colour does not change it, a footprint or flag does', () => {
    const base = testRegistry().collisionText;
    expect(parseDecorRegistry(withType({ description: 'Another sentence.', color: '#111111', label: 'Shrub' })).collisionText).toBe(base);
    expect(parseDecorRegistry(withType({ footprint: { shape: 'ellipse', rx: 17, ry: 8 } })).collisionText).not.toBe(base);
    expect(parseDecorRegistry(withType({ passable: false })).collisionText).not.toBe(base);
    expect(parseDecorRegistry(withType({ shootThrough: false })).collisionText).not.toBe(base);
    // independent of the order types appear in the file
    const reversed = registryJson();
    reversed.groups.reverse();
    expect(parseDecorRegistry(reversed).collisionText).toBe(base);
  });

  it.each([
    ['not an object', [], /expected a JSON object/],
    ['a wrong version', { version: 2, groups: [] }, /version 2 is not supported/],
    ['no groups array', { version: 1 }, /"groups" must be an array/],
  ])('rejects %s', (_, json, pattern) => {
    expect(problemOf(json)).toMatch(pattern);
  });

  it.each([
    ['a bad type id', { id: 'Bad Id' }, /types\[0\]\.id: expected a lower-case id/],
    ['a missing label', { label: '' }, /label: expected a name/],
    ['a long description', { description: 'x'.repeat(DECOR_DESCRIPTION_MAX + 1) }, /description: expected one sentence/],
    ['no description', { description: undefined }, /description: expected one sentence/],
    ['a bad colour', { color: 'green' }, /color: expected a base colour/],
    ['a short colour', { color: '#fff' }, /color: expected a base colour/],
    ['a non-boolean passable', { passable: 'yes' }, /passable: expected true or false/],
    ['a missing shootThrough', { shootThrough: undefined }, /shootThrough: expected true or false/],
    ['a missing footprint', { footprint: undefined }, /footprint: expected an object/],
    ['an unknown footprint shape', { footprint: { shape: 'star', rx: 1, ry: 1 } }, /"shape" must be "ellipse" or "rect"/],
    ['an ellipse without radii', { footprint: { shape: 'ellipse', rx: 5 } }, /an ellipse needs rx and ry/],
    ['a zero radius', { footprint: { shape: 'ellipse', rx: 0, ry: 5 } }, /an ellipse needs rx and ry/],
    ['a rect with a NaN side', { footprint: { shape: 'rect', w: Number.NaN, h: 5 } }, /a rect needs w and h/],
    ['a huge rect', { footprint: { shape: 'rect', w: 5000, h: 5 } }, /a rect needs w and h/],
  ])('rejects a type with %s', (_, patch, pattern) => {
    expect(problemOf(withType(patch))).toMatch(pattern);
  });

  it('rejects a type id used twice (also across groups) and a group id used twice', () => {
    const dup = registryJson();
    dup.groups[1].types[0].id = 'bush';
    expect(problemOf(dup)).toMatch(/"bush" is used twice/);
    const dupGroup = registryJson();
    dupGroup.groups[1].id = 'bush';
    expect(problemOf(dupGroup)).toMatch(/groups\[1\]\.id: "bush" is used twice/);
  });

  it('lists several problems at once, up to a limit, and names the file', () => {
    const json = registryJson();
    for (const t of json.groups[1].types) t.color = 'nope';
    json.groups[0].types[0].passable = 1;
    const message = problemOf(json);
    expect(message.startsWith('reg.json: ')).toBe(true);
    expect(message.match(/color: expected/g)).toHaveLength(2);
    expect(message).toMatch(/passable: expected true or false/);
  });
});
