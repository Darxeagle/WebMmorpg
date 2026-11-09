import { describe, it, expect } from 'vitest';
import { validateValue, validateParams, formatError, coerceCliValue, toJsonSchema, describeParams, childPath } from '../lib/cli/schema.js';

const messages = (res) => res.errors.map(formatError);

describe('validateValue: types', () => {
  it('accepts valid values of every type', () => {
    expect(validateValue({ type: 'string' }, 'a').ok).toBe(true);
    expect(validateValue({ type: 'integer' }, -3).ok).toBe(true);
    expect(validateValue({ type: 'number' }, 1.5).ok).toBe(true);
    expect(validateValue({ type: 'boolean' }, false).ok).toBe(true);
    expect(validateValue({ type: 'array' }, []).ok).toBe(true);
    expect(validateValue({ type: 'object' }, {}).ok).toBe(true);
    expect(validateValue({ type: 'any' }, null).ok).toBe(true);
  });

  it('rejects wrong types with "expected X, got Y"', () => {
    expect(messages(validateValue({ type: 'integer' }, 'abc', 'count'))).toEqual(['count: expected integer, got "abc"']);
    expect(messages(validateValue({ type: 'integer' }, 1.5, 'count'))).toEqual(['count: expected integer, got 1.5']);
    expect(messages(validateValue({ type: 'number' }, NaN, 'n'))).toEqual(['n: expected number, got NaN']);
    expect(messages(validateValue({ type: 'string' }, 5, 's'))).toEqual(['s: expected string, got 5']);
    expect(messages(validateValue({ type: 'boolean' }, 'yes', 'b'))).toEqual(['b: expected boolean, got "yes"']);
    expect(messages(validateValue({ type: 'array' }, {}, 'a'))).toEqual(['a: expected array, got object']);
    expect(messages(validateValue({ type: 'object' }, [], 'o'))).toEqual(['o: expected object, got array']);
    expect(messages(validateValue({ type: 'object' }, null, 'o'))).toEqual(['o: expected object, got null']);
    expect(messages(validateValue({ type: 'string' }, undefined, 's'))).toEqual(['s: expected string, got nothing']);
  });

  it('truncates very long strings in messages', () => {
    const long = 'x'.repeat(200);
    const msg = messages(validateValue({ type: 'integer' }, long, 'p'))[0];
    expect(msg.length).toBeLessThan(80);
    expect(msg).toContain('...');
  });
});

describe('validateValue: constraints', () => {
  it('enum', () => {
    expect(messages(validateValue({ type: 'string', enum: ['a', 'b'] }, 'c', 'x'))).toEqual(['x: expected one of "a", "b", got "c"']);
    expect(validateValue({ type: 'string', enum: ['a', 'b'] }, 'a').ok).toBe(true);
    expect(validateValue({ type: 'integer', enum: [1] }, 1).ok).toBe(true);
  });

  it('min / max', () => {
    expect(messages(validateValue({ type: 'integer', min: 1 }, 0, 'n'))).toEqual(['n: expected >= 1, got 0']);
    expect(messages(validateValue({ type: 'number', max: 5 }, 6, 'n'))).toEqual(['n: expected <= 5, got 6']);
    expect(validateValue({ type: 'integer', min: 1, max: 5 }, 5).ok).toBe(true);
  });

  it('minLength / maxLength / pattern', () => {
    expect(messages(validateValue({ type: 'string', minLength: 2 }, 'a', 's'))).toEqual(['s: expected at least 2 character(s), got 1']);
    expect(messages(validateValue({ type: 'string', maxLength: 2 }, 'abc', 's'))).toEqual(['s: expected at most 2 character(s), got 3']);
    expect(messages(validateValue({ type: 'string', pattern: '^[a-z]+$' }, 'AB', 's'))).toEqual(['s: expected to match /^[a-z]+$/, got "AB"']);
    expect(validateValue({ type: 'string', pattern: '^[a-z]+$' }, 'ab').ok).toBe(true);
  });

  it('minItems / maxItems', () => {
    expect(messages(validateValue({ type: 'array', minItems: 2 }, [1], 'a'))).toEqual(['a: expected at least 2 item(s), got 1']);
    expect(messages(validateValue({ type: 'array', maxItems: 1 }, [1, 2], 'a'))).toEqual(['a: expected at most 1 item(s), got 2']);
  });
});

describe('validateValue: nesting and paths', () => {
  const point = { type: 'object', properties: { x: { type: 'integer', required: true }, y: { type: 'integer', required: true } } };
  const op = { type: 'object', properties: { op: { type: 'string', required: true }, points: { type: 'array', items: point } } };
  const batch = { type: 'object', properties: { ops: { type: 'array', required: true, items: op } } };

  it('qualifies errors with the full path: ops[3].points[2].x: expected integer, got "abc"', () => {
    const ops = Array.from({ length: 4 }, () => ({ op: 'poly', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }] }));
    ops[3].points[2].x = 'abc';
    expect(messages(validateValue(batch, { ops }))).toEqual(['ops[3].points[2].x: expected integer, got "abc"']);
  });

  it('reports every error, not just the first', () => {
    const res = validateValue(batch, { ops: [{ points: [{ x: 'a' }] }, { op: 5 }] });
    expect(messages(res)).toEqual([
      'ops[0].op: required',
      'ops[0].points[0].x: expected integer, got "a"',
      'ops[0].points[0].y: required',
      'ops[1].op: expected string, got 5',
    ]);
    expect(res.ok).toBe(false);
  });

  it('missing required and unknown properties', () => {
    expect(messages(validateValue(batch, {}))).toEqual(['ops: required']);
    expect(messages(validateValue(batch, { ops: [], extra: 1 }))).toEqual(['extra: unknown property']);
    expect(messages(validateValue(batch, { ops: [{ op: 'a', bogus: true }] }))).toEqual(['ops[0].bogus: unknown property']);
  });

  it('additionalProperties: true keeps unknown properties', () => {
    const res = validateValue({ type: 'object', additionalProperties: true, properties: { op: { type: 'string', required: true } } }, { op: 'a', extra: [1, 2] });
    expect(res.ok).toBe(true);
    expect(res.value).toEqual({ op: 'a', extra: [1, 2] });
  });

  it('applies defaults to a copy and never mutates the input or the schema', () => {
    const schema = { type: 'object', properties: { n: { type: 'integer', default: 7 }, tags: { type: 'array', items: { type: 'string' }, default: [] } } };
    const input = {};
    const res = validateValue(schema, input);
    expect(res.value).toEqual({ n: 7, tags: [] });
    expect(input).toEqual({});
    expect(schema.properties.n.default).toBe(7);
  });

  it('childPath builds dotted and indexed paths', () => {
    expect(childPath('', 'a')).toBe('a');
    expect(childPath('a', 'b')).toBe('a.b');
    expect(childPath('a', 3)).toBe('a[3]');
    expect(childPath('a[3]', 'x')).toBe('a[3].x');
  });
});

describe('validateParams', () => {
  const params = {
    map: { type: 'string', required: true, positional: 0 },
    territory: { type: 'string', required: true },
    padding: { type: 'integer', min: 0, default: 10 },
    force: { type: 'boolean' },
  };

  it('validates a command args object; error paths are plain parameter names', () => {
    expect(messages(validateParams(params, { map: 'demo', territory: 5 }))).toEqual(['territory: expected string, got 5']);
    expect(messages(validateParams(params, { map: 'demo' }))).toEqual(['territory: required']);
    expect(messages(validateParams(params, { map: 'demo', territory: 'x', bogus: 1 }))).toEqual(['bogus: unknown property']);
    expect(messages(validateParams(params, { map: 'demo', territory: 'x', padding: -1 }))).toEqual(['padding: expected >= 0, got -1']);
  });

  it('fills defaults and drops nothing declared', () => {
    const res = validateParams(params, { map: 'demo', territory: 'x' });
    expect(res.ok).toBe(true);
    expect(res.value).toEqual({ map: 'demo', territory: 'x', padding: 10 });
  });

  it('rejects a non-object args value', () => {
    expect(messages(validateParams(params, 'nope'))).toEqual(['args: expected object, got "nope"']);
  });
});

describe('coerceCliValue', () => {
  it('converts unambiguous numerics and booleans, leaves everything else for the validator to report', () => {
    expect(coerceCliValue({ type: 'integer' }, '12')).toBe(12);
    expect(coerceCliValue({ type: 'integer' }, '-3')).toBe(-3);
    expect(coerceCliValue({ type: 'number' }, '1.5')).toBe(1.5);
    expect(coerceCliValue({ type: 'integer' }, 'abc')).toBe('abc');
    expect(coerceCliValue({ type: 'integer' }, '1.5')).toBe(1.5); // coerced; the validator then rejects it as non-integer
    expect(coerceCliValue({ type: 'boolean' }, 'true')).toBe(true);
    expect(coerceCliValue({ type: 'boolean' }, 'maybe')).toBe('maybe');
    expect(coerceCliValue({ type: 'string' }, '12')).toBe('12');
    expect(coerceCliValue({ type: 'array', items: { type: 'integer' } }, ['1', '2', 'x'])).toEqual([1, 2, 'x']);
    expect(coerceCliValue({ type: 'boolean' }, true)).toBe(true);
  });
});

describe('toJsonSchema / describeParams', () => {
  const params = {
    map: { type: 'string', required: true, positional: 0, description: 'Map id.' },
    steps: { type: 'integer', min: 1, max: 9, default: 1 },
    mode: { type: 'string', enum: ['a', 'b'] },
    tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
    cfg: { type: 'object', properties: { depth: { type: 'integer', required: true } } },
  };

  it('generates a JSON Schema for the MCP inputSchema (CLI hints dropped)', () => {
    const js = toJsonSchema(params);
    expect(js.type).toBe('object');
    expect(js.required).toEqual(['map']);
    expect(js.additionalProperties).toBe(false);
    expect(js.properties.map).toEqual({ type: 'string', description: 'Map id.' });
    expect(js.properties.steps).toMatchObject({ type: 'integer', minimum: 1, maximum: 9, default: 1 });
    expect(js.properties.mode.enum).toEqual(['a', 'b']);
    expect(js.properties.tags).toMatchObject({ type: 'array', items: { type: 'string' }, minItems: 1 });
    expect(js.properties.cfg).toMatchObject({ type: 'object', required: ['depth'] });
    expect(JSON.stringify(js)).not.toContain('positional');
  });

  it('describeParams flattens for help output', () => {
    const d = describeParams(params);
    expect(d[0]).toEqual({ name: 'map', type: 'string', required: true, positional: 0, description: 'Map id.' });
    expect(d[1]).toMatchObject({ name: 'steps', required: false, default: 1 });
  });
});
