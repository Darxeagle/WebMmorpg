// H4 (F6 / F11): `order: {above|below: "@feature"}` with a composite target. A feature that holds shapes of several kinds (a lake: colour zones AND crossing
// points) is cut down to the shapes of the array being ordered; when nothing of the target is in that array the failure shows a form that works.

import { describe, it, expect } from 'vitest';
import { engine, failure } from './helpers.js';

const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45', name: 'Wash' };
const LAKE = { op: 'lake.add', as: 'pond', name: 'Pond', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 400, ry: 300 }, crossings: [{ kind: 'ford', from: [-600, 0], to: [600, 0], width: 90 }] };
const moss = (order) => ({ op: 'colorZone.add', as: 'moss', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 200, ry: 100 }, color: '#445533', name: 'Moss', order });
const names = (out) => out.model.colorZones.map((z) => z.name);

describe('order with a composite target', () => {
  it('below / above "@pond" (colour zones AND points): the target is cut down to its colour zones', () => {
    const below = engine([WASH, LAKE, moss({ below: '@pond' })]);
    expect(below.ok, JSON.stringify(below.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    expect(names(below)).toEqual(['Wash', 'Moss', 'Pond Shore', 'Pond Water', 'Pond Deep 1', 'Pond Deep 2', 'Pond Deep 3', 'Pond Ford']);
    const above = engine([WASH, LAKE, moss({ above: '@pond' })]);
    expect(names(above).slice(-2)).toEqual(['Pond Ford', 'Moss']);
  });

  it('the long form {"tag","kind"} still works and gives the same order', () => {
    const viaTag = engine([WASH, LAKE, moss({ below: { tag: 'pond', kind: 'colorZone' } })]);
    expect(names(viaTag)).toEqual(names(engine([WASH, LAKE, moss({ below: '@pond' })])));
  });

  it('a re-apply of a batch with a composite order target changes nothing', () => {
    const ops = [WASH, LAKE, moss({ below: '@pond' })];
    const first = engine(ops);
    const again = engine(ops, { model: first.model });
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });

  it('a target with no colour zone in it fails with the kinds it has and a form that works', () => {
    const f = failure([WASH, { op: 'rect.add', as: 'crate', cx: 0, cy: 0, w: 10, h: 10 }, moss({ above: '@crate' })]);
    expect(f.code).toBe('OPS-001');
    expect(f.message).toMatch(/^ops\[2\] colorZone\.add: order: above\/below only works between shapes of the same array/);
    expect(f.message).toMatch(/the reference has no colorZone \(it has: rect\)/);
    expect(f.hint).toContain('{"above": {"tag": "crate", "kind": "colorZone"}}');
  });

  it('F11: successive "above @wash" ops stack in REVERSE (each lands directly above the wash); chaining each above the previous feature gives the creation order', () => {
    const patch = (as, color, order) => ({ op: 'colorZone.add', as, name: as, shape: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 200 }, color, order });
    const camp = patch('camp', '#999999'); // no order: appended on top of everything
    const reversed = engine([WASH, patch('forest', '#111111', { above: '@wash' }), patch('grass', '#222222', { above: '@wash' }), patch('scorch', '#333333', { above: '@wash' }), camp]);
    expect(names(reversed)).toEqual(['Wash', 'scorch', 'grass', 'forest', 'camp']);
    const chained = engine([WASH, patch('forest', '#111111', { above: '@wash' }), patch('grass', '#222222', { above: '@forest' }), patch('scorch', '#333333', { above: '@grass' }), camp]);
    expect(names(chained)).toEqual(['Wash', 'forest', 'grass', 'scorch', 'camp']);
    // and both are fixed points: applying again changes nothing
    expect(engine([WASH, patch('forest', '#111111', { above: '@wash' }), patch('grass', '#222222', { above: '@forest' }), patch('scorch', '#333333', { above: '@grass' }), camp], { model: chained.model }).diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });
});
