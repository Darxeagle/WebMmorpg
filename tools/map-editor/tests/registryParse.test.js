// model/registryParse.js: the groups -> items walk the decor registry uses. Each registry's own suite covers its fields;
// this pins the walk itself on a toy format: ids, labels, duplicates, the error that collects up to MAX_PROBLEMS problems.
import { describe, it, expect } from 'vitest';
import { parseGroupedRegistry, isPlain, ID_PATTERN, LABEL_MAX, MAX_PROBLEMS } from '../src/model/registryParse.js';

const spec = (extra = {}) => ({
  version: 7,
  layout: '{ "version": 7, "groups": [...] }',
  itemsKey: 'things',
  itemShape: '{ id, label, size }',
  examples: { group: 'tools', item: 'big_saw' },
  fail: (message) => {
    throw new Error(message);
  },
  parseItem(item, bad) {
    if (typeof item.size !== 'number') bad(`size: expected a number, got ${JSON.stringify(item.size)}`);
    return { size: item.size };
  },
  ...extra,
});
const file = (groups) => ({ version: 7, groups });
const problems = (json, s = spec()) => {
  try {
    parseGroupedRegistry(json, s);
  } catch (err) {
    return err.message;
  }
  throw new Error('expected an error');
};

describe('parseGroupedRegistry', () => {
  it('returns the groups with the items the hook kept, labels trimmed, unknown keys dropped', () => {
    const out = parseGroupedRegistry(file([{ id: 'tools', label: ' Tools ', junk: 1, things: [{ id: 'saw', label: ' Saw ', size: 3, junk: 2 }] }]), spec());
    expect(out).toEqual([{ id: 'tools', label: 'Tools', things: [{ id: 'saw', label: 'Saw', size: 3 }] }]);
  });

  it('refuses a file that is not an object, has another version or no groups array', () => {
    expect(problems([])).toContain('expected a JSON object { "version": 7, "groups": [...] }');
    expect(problems({ version: 6, groups: [] })).toContain('version 6 is not supported; the registry must be version 7: { "version": 7, "groups": [...] }');
    expect(problems({ version: 7 })).toContain('"groups" must be an array of { id, label, things }');
  });

  it('lists every problem of a group and an item in one message, each with its place', () => {
    const msg = problems(file([{ id: 'Bad', label: '', things: [{ id: 'saw', label: 'Saw', size: 1 }, { id: 'saw', label: 'x'.repeat(LABEL_MAX + 1), size: 1 }, { id: 'blade', label: 'Blade', size: 'x' }, 5] }, { id: 'ok', label: 'Ok', things: 'nope' }]));
    expect(msg).toContain('groups[0].id: expected a lower-case id like "tools"');
    expect(msg).toContain('groups[0].label: expected a name of 1 to 80 characters');
    expect(msg).toContain('groups[0].things[1].id: "saw" is used twice');
    expect(msg).toContain('groups[0].things[1].label');
    expect(msg).toContain('groups[0].things[2].size: expected a number, got "x"');
    expect(msg).toContain('groups[0].things[3]: expected an object { id, label, size }');
    expect(msg).toContain('groups[1].things: expected an array');
  });

  it('a duplicate id counts across groups, and an item with a problem does not claim its id', () => {
    expect(problems(file([{ id: 'a', label: 'A', things: [{ id: 'x', label: 'X', size: 1 }] }, { id: 'a', label: 'A', things: [{ id: 'x', label: 'X', size: 1 }] }]))).toMatch(/groups\[1\]\.id: "a" is used twice; groups\[1\]\.things\[0\]\.id: "x" is used twice/);
    const twice = problems(file([{ id: 'a', label: 'A', things: [{ id: 'x', label: 'X', size: 'bad' }, { id: 'x', label: 'X', size: 1 }] }]));
    expect(twice).toContain('size: expected a number');
    expect(twice).not.toContain('used twice');
  });

  it('stops listing after MAX_PROBLEMS and says so', () => {
    const many = Array.from({ length: MAX_PROBLEMS + 3 }, (_, i) => ({ id: `g${i}`, label: '', things: [] }));
    const msg = problems(file(many));
    expect(msg.split('; ').filter((p) => p.includes('.label')).length).toBe(MAX_PROBLEMS);
    expect(msg.endsWith('; ...')).toBe(true);
  });
});

describe('the shared constants', () => {
  it('an id is lower case, starts with a letter and has at most 40 characters', () => {
    expect(ID_PATTERN.test('hay_bales')).toBe(true);
    expect(ID_PATTERN.test('Hay')).toBe(false);
    expect(ID_PATTERN.test('1hay')).toBe(false);
    expect(ID_PATTERN.test(`a${'b'.repeat(40)}`)).toBe(false);
    expect(isPlain({})).toBe(true);
    expect(isPlain([])).toBe(false);
    expect(isPlain(null)).toBe(false);
  });
});
