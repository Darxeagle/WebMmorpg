// ops/params.js: the schema fragments and static checks several ops share (confirmRename, kind labels, centres, "exactly one of", false-or-object options).

import { describe, it, expect } from 'vitest';
import { confirmRename, kindLabel, applyName, checkCentre, exactlyOne, optional, checkOptional } from '../../lib/ops/params.js';
import { validateValue } from '../../lib/cli/schema.js';

describe('confirmRename and kindLabel', () => {
  it('confirmRename is the one boolean flag (default false) with the op-specific words in one sentence', () => {
    expect(confirmRename()).toMatchObject({ type: 'boolean', default: false });
    expect(confirmRename().description).toBe('Allow a re-run to drop or rename a zone/point name that existed before this batch (contract names are locked).');
    expect(confirmRename('a camp name').description).toMatch(/drop or rename a camp name that existed/);
    expect(validateValue({ type: 'object', properties: { confirmRename: confirmRename() } }, {}).value).toEqual({ confirmRename: false });
  });

  it('kindLabel is a free text of 1 to 60 characters', () => {
    const schema = { type: 'object', properties: { kind: kindLabel() } };
    expect(validateValue(schema, { kind: 'Wall' }).ok).toBe(true);
    expect(validateValue(schema, { kind: '' }).ok).toBe(false);
    expect(validateValue(schema, { kind: 'x'.repeat(61) }).ok).toBe(false);
  });
});

describe('applyName', () => {
  it('fills in every {n} of a name pattern (the paint ops, the gradients and scatter all name their pieces this way)', () => {
    expect(applyName('Outcrop {n}', 7)).toBe('Outcrop 7');
    expect(applyName('{n}-{n}', 3)).toBe('3-3');
    expect(applyName('No number', 3)).toBe('No number');
  });
});

describe('checkCentre', () => {
  const run = (p, opts) => {
    const errors = [];
    checkCentre(p, 'p', errors, opts);
    return errors.map((e) => e.message);
  };

  it('required: at, or cx and cy; one of them only, or both ways at once, is an error', () => {
    expect(run({ at: [0, 0] })).toEqual([]);
    expect(run({ cx: 1, cy: 2 })).toEqual([]);
    expect(run({})[0]).toMatch(/centre is missing/);
    expect(run({ cx: 1 })[0]).toMatch(/centre is missing/);
    expect(run({ at: [0, 0], cx: 1, cy: 2 })[0]).toMatch(/either "at" or "cx"\+"cy", not both/);
  });

  it('optional (the centre may come from elsewhere): absent is fine, half-given or given twice is not', () => {
    expect(run({}, { optional: true })).toEqual([]);
    expect(run({ at: [0, 0] }, { optional: true })).toEqual([]);
    expect(run({ cx: 1, cy: 2 }, { optional: true })).toEqual([]);
    expect(run({ cx: 1 }, { optional: true })[0]).toMatch(/"cx" and "cy" go together/);
    expect(run({ at: [0, 0], cy: 2 }, { optional: true })[0]).toMatch(/not both/);
  });
});

describe('exactlyOne', () => {
  const run = (obj, keys, opts) => {
    const errors = [];
    const given = exactlyOne(obj, keys, 'p.x', errors, opts);
    return { given, errors };
  };

  it('one key given is fine and is returned; none or several is an error that names what was given', () => {
    expect(run({ a: 1 }, ['a', 'b'])).toEqual({ given: ['a'], errors: [] });
    const none = run({}, ['a', 'b']);
    expect(none.errors).toEqual([{ path: 'p.x', message: 'give exactly one of "a", "b" (got none)' }]);
    expect(none.given).toEqual([]);
    const two = run({ a: 1, b: 2 }, ['a', 'b']);
    expect(two.errors[0].message).toBe('give exactly one of "a", "b" (got a + b)');
    expect(two.given).toEqual(['a', 'b']);
  });

  it('undefined does not count as given; false, 0 and null do', () => {
    expect(run({ a: undefined, b: 2 }, ['a', 'b']).errors).toEqual([]);
    expect(run({ a: 0 }, ['a', 'b']).errors).toEqual([]);
    expect(run({ a: false, b: null }, ['a', 'b']).errors).toHaveLength(1);
  });

  it('what / explain shape the wording for the agent', () => {
    expect(run({}, ['dist', 't'], { what: 'position key' }).errors[0].message).toBe('give exactly one position key (dist, t), got none');
    expect(run({}, ['path', 'outline'], { explain: '"path" is a line, "outline" a ring' }).errors[0].message).toBe('give exactly one of "path", "outline" (got none): "path" is a line, "outline" a ring');
  });
});

describe('optional objects', () => {
  const defaults = { width: 60, color: '#cdbb8a' };

  it('false and null are off, true and undefined are the defaults, an object overlays them (the defaults are never shared)', () => {
    expect(optional(false, defaults)).toBeNull();
    expect(optional(null, defaults)).toBeNull();
    expect(optional(undefined, defaults)).toEqual(defaults);
    expect(optional(true, defaults)).toEqual(defaults);
    expect(optional({ width: 10 }, defaults)).toEqual({ width: 10, color: '#cdbb8a' });
    expect(optional(undefined, defaults)).not.toBe(defaults);
  });

  it('checkOptional accepts false/true/undefined and checks keys, numbers, whole numbers and colours', () => {
    const errors = [];
    const fields = { width: { min: 5, max: 400 }, steps: { min: 1, max: 8, integer: true }, color: { color: true } };
    for (const v of [undefined, true, false, {}, { width: 5, steps: 8, color: '#abc' }]) checkOptional(v, 'p', errors, fields);
    expect(errors).toEqual([]);
    for (const bad of [{ width: 4 }, { width: 'x' }, { steps: 1.5 }, { color: 'red' }, { depth: 1 }, 'wide', [1], null]) checkOptional(bad, 'p', errors, fields);
    expect(errors).toHaveLength(8);
    expect(errors.map((e) => e.path)).toEqual(['p.width', 'p.width', 'p.steps', 'p.color', 'p.depth', 'p', 'p', 'p']);
  });

  it('with trueOk: false only false or an object is allowed (true is the wrong type); the message says so', () => {
    const errors = [];
    const fields = { color: { color: true } };
    checkOptional(true, 'p', errors, fields, { trueOk: false });
    checkOptional(false, 'p', errors, fields, { trueOk: false });
    checkOptional({ color: '#abc' }, 'p', errors, fields, { trueOk: false });
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe('expected false or an object { color }');
    const open = [];
    checkOptional('x', 'p', open, fields);
    expect(open[0].message).toBe('expected false, true or an object { color }');
  });

  it('the other field kinds: a name (1 to 120 characters), a point, and a nested schema', () => {
    const towers = { type: 'object', properties: { size: { type: 'number', min: 8, max: 400 } } };
    const fields = { zone: { string: true }, at: { point: true }, towers: { schema: towers } };
    const good = [];
    checkOptional({ zone: 'Plaza', at: [10, 20], towers: { size: 40 } }, 'p', good, fields, { trueOk: false });
    expect(good).toEqual([]);
    const bad = [];
    checkOptional({ zone: '' }, 'p', bad, fields, { trueOk: false });
    checkOptional({ zone: 'x'.repeat(121) }, 'p', bad, fields, { trueOk: false });
    checkOptional({ towers: { size: 2 } }, 'p', bad, fields, { trueOk: false });
    checkOptional({ at: 'nowhere' }, 'p', bad, fields, { trueOk: false });
    expect(bad.map((e) => e.path)).toEqual(['p.zone', 'p.zone', 'p.towers.size', 'p.at']);
    expect(bad[0].message).toMatch(/1 to 120 characters/);
  });
});
