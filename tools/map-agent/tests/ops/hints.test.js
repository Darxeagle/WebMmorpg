// CLI-005 hints are specific to the op and the field (pilot friction P-F13): they say what the field accepts and where to
// read more, instead of the same "batch format" line for every error.

import { describe, it, expect } from 'vitest';
import { setup, batchOf } from './helpers.js';
import { batchHint, GENERIC_BATCH_HINT } from '../../lib/cli/batchHints.js';
import { opSchemas } from '../../lib/ops/library.js';

const first = (res) => res.envelope.diagnostics[0];

describe('CLI-005 hints name the op and the field', () => {
  it('a bad colour: the field description, what it expects, and the --describe pointer', async () => {
    const t = await setup();
    const res = await t.apply(batchOf([{ op: 'colorZone.add', as: 'w', shape: { type: 'territory' }, color: 'red' }]));
    const d = first(res);
    expect(d).toMatchObject({ code: 'CLI-005' });
    expect(d.message).toMatch(/^ops\[0\]\.color: expected to match/);
    expect(d.hint).toMatch(/^colorZone\.add "color": Ground colour \(a hex colour; query <map> palette lists the named ones\)\. expects a string in the documented format\. See: apply <map> --describe colorZone\.add$/);
  });

  it('an enum field lists its allowed values', async () => {
    const t = await setup();
    const d = first(await t.apply(batchOf([{ op: 'polygon.add', as: 'p', shape: [[0, 0], [9, 0], [9, 9]], holes: 'maybe' }])));
    expect(d.hint).toMatch(/polygon\.add "holes": .*allowed values: "split", "error"\. See: apply <map> --describe polygon\.add$/);
  });

  it('a required field: the hint says what the field is', async () => {
    const t = await setup();
    const d = first(await t.apply(batchOf([{ op: 'zone.add', as: 'z', shape: { type: 'territory' } }])));
    expect(d.message).toBe('ops[0].name: required');
    expect(d.hint).toMatch(/^zone\.add "name": Exact zone name \(contract name\)\./);
  });

  it('a field with a format marker says in words what it takes (point, shape, target, order)', async () => {
    const t = await setup();
    const point = first(await t.apply(batchOf([{ op: 'road.add', as: 'r', path: [[0, 0], 'x'], width: 10, color: '#111111' }])));
    expect(point.message).toMatch(/^ops\[0\]\.path\[1\]:/);
    expect(point.hint).toMatch(/road\.add "path": .*expects an array of points/);
    const shape = first(await t.apply(batchOf([{ op: 'polygon.add', as: 'p', shape: { type: 'rect', cx: 0, cy: 0, w: 'wide', h: 5 } }])));
    expect(shape.message).toMatch(/^ops\[0\]\.shape\.w: expected number/);
    expect(shape.hint).toMatch(/polygon\.add "shape": .*expects a ShapeSpec: an object with a "type"/);
    const order = first(await t.apply(batchOf([{ op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 5, h: 5, order: 'middle' }])));
    expect(order.hint).toMatch(/rect\.add "order": .*"front", "back", an integer index/);
  });

  it('an unknown parameter suggests the nearest real one and lists them all', async () => {
    const t = await setup();
    const d = first(await t.apply(batchOf([{ op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 5, h: 5, colour: '#111111' }])));
    expect(d.message).toBe('ops[0].colour: unknown property');
    expect(d.hint).toMatch(/^"colour" is not a parameter of rect\.add; did you mean "color"\? Parameters: as, seed, at, cx, cy, w, h, rot, name, color, /);
    expect(d.hint).toMatch(/See: apply <map> --describe rect\.add$/);
  });

  it('an unknown op suggests the nearest op and points at --catalog', async () => {
    const t = await setup();
    const near = first(await t.apply(batchOf([{ op: 'rect.ad', cx: 0, cy: 0, w: 5, h: 5 }])));
    expect(near.message).toMatch(/^ops\[0\]\.op: unknown op "rect\.ad"/);
    expect(near.hint).toBe('did you mean "rect.add"? "apply <map> --catalog" lists every op with its parameters and an example');
    const far = first(await t.apply(batchOf([{ op: 'wall.build' }])));
    expect(far.hint).toBe('"apply <map> --catalog" lists every op with its parameters and an example');
  });

  it('the same for a single --op, and the batch-level errors keep the generic batch-format hint', async () => {
    const t = await setup();
    const one = await t.cli('apply', t.id, '--op', JSON.stringify({ op: 'colorZone.add', as: 'w', shape: { type: 'territory' }, color: 'red' }));
    expect(first(one).hint).toMatch(/^colorZone\.add "color": /);
    const header = first(await t.apply(batchOf([{ op: 'note', text: 'x' }], { seed: 'x' })));
    expect(header.message).toBe('seed: expected integer, got "x"');
    expect(header.hint).toBe(GENERIC_BATCH_HINT);
  });

  it('batchHint is a pure function of the error and the op declarations; hints are ASCII and short', () => {
    const schemas = opSchemas();
    const raw = [{ op: 'spawn.set', at: 'nowhere' }];
    const hint = batchHint({ path: 'ops[0].at', message: 'expected a point' }, { ops: raw, opSchemas: schemas });
    expect(hint).toMatch(/^spawn\.set "at": /);
    expect(hint).toMatch(/^[\x20-\x7e]*$/);
    expect(hint.length).toBeLessThan(420);
    expect(batchHint({ path: 'ops[7].x', message: 'm' }, { ops: raw, opSchemas: schemas })).toBe(GENERIC_BATCH_HINT);
    expect(batchHint({ path: 'label', message: 'm' })).toBe(GENERIC_BATCH_HINT);
    expect(batchHint({ path: 'ops[0].zzz', message: 'unknown property' }, { ops: raw, opSchemas: schemas })).toMatch(/^"zzz" is not a parameter of spawn\.set\. Parameters: as, seed, at\./);
  });
});
