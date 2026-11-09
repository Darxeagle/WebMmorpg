// H4 (B3 / F2): the bands of a gradient the tool made are NESTED discs (a rim: annuli), painted over on purpose. Validation must not report that as
// "hidden under later zones"; hand-made paint and the cells of paint.patches are judged exactly as before.

import { describe, it, expect } from 'vitest';
import { engine } from '../ops/helpers.js';
import { WORLD, CAMPS, PAINT } from '../ops/camps/world.js';
import { Territory } from '../../lib/territory/Territory.js';
import { validateMap } from '../../lib/validation/validate.js';

const BLOB = Territory.fromSpec('blob:4000x4000:seed=7');
const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6b6340', name: 'Ground wash' };
const SHADOW = ['cz.fully_shadowed', 'cz.partly_shadowed'];
const run = (ops, territory = BLOB) => {
  const out = engine(ops, { territory });
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const shadowFindings = (model, territory = BLOB) => validateMap(model, territory, { mapId: 'demo' }).findings.filter((f) => SHADOW.includes(f.id));

describe('gradient bands are not reported as shadowed (they are the tool\'s own nested output)', () => {
  const fill = { op: 'paint.rings', as: 'scorch', area: { type: 'ellipse', cx: -300, cy: 200, rx: 300, ry: 260 }, palette: ['#4a3f35', '#2d2723'], depth: 150 };

  it('a paint.rings fill (role halo) over a wash: nested discs, nothing reported', () => {
    const out = run([WASH, fill]);
    const bands = out.model.colorZones.filter((z) => z.role === 'halo');
    expect(bands.length).toBeGreaterThanOrEqual(4);
    expect(shadowFindings(out.model)).toEqual([]);
  });

  it('the same geometry WITHOUT the marker (hand-made nested discs) is reported, so the exemption is the role and not a blind spot', () => {
    const out = run([WASH, fill]);
    for (const z of out.model.colorZones) delete z.role;
    expect(shadowFindings(out.model).length).toBeGreaterThan(0);
  });

  it('a paint.rings rim (role rim) and a depth-ringed lake (role deep) are exempt as well', () => {
    const rim = { op: 'paint.rings', as: 'rim', area: { type: 'territory' }, mode: 'rim', palette: ['#4a5e30', '#141a0e'], depth: 220 };
    expect(shadowFindings(run([WASH, rim]).model)).toEqual([]);
    const lake = { op: 'lake.add', as: 'pond', name: 'Pond', shape: { type: 'blob', at: [0, 0], rx: 420, ry: 300, seed: 3 }, water: { deep: { steps: 4, step: 40 } } };
    const withLake = run([WASH, lake]).model;
    expect(withLake.colorZones.filter((z) => z.role === 'deep').length).toBeGreaterThanOrEqual(3);
    expect(shadowFindings(withLake)).toEqual([]);
  });

  it('a camp halo and clearing (camp.place paint) report nothing', () => {
    const out = run([...WORLD, { ...CAMPS, paint: PAINT }]);
    expect(out.model.colorZones.some((z) => z.role === 'halo')).toBe(true);
    expect(shadowFindings(out.model)).toEqual([]);
  });

  it('real shadowing still reports: a hand-made zone under a later one, and a biome cell under a gradient band that covers it', () => {
    const handMade = [
      WASH,
      { op: 'colorZone.add', as: 'low', shape: { type: 'ellipse', cx: 900, cy: 900, rx: 200, ry: 160 }, color: '#112233', name: 'Low' },
      { op: 'colorZone.add', as: 'high', shape: { type: 'ellipse', cx: 900, cy: 900, rx: 260, ry: 220 }, color: '#445566', name: 'High' },
    ];
    expect(shadowFindings(run(handMade).model).map((f) => f.subject.name)).toEqual(['Low']);
    // a paint.patches cell is real ground paint: a halo painted over it hides it, and the halo being exempt does not exempt what lies under it
    const patchesUnderHalo = [
      WASH,
      { op: 'paint.patches', as: 'meadow', area: { type: 'ellipse', cx: 0, cy: 0, rx: 220, ry: 200 }, palette: ['#7d9a4d', '#759448'], cell: [120, 200], name: 'Meadow {n}', accents: undefined },
      { op: 'paint.rings', as: 'pool', area: { type: 'ellipse', cx: 0, cy: 0, rx: 330, ry: 330 }, palette: ['#35597a', '#1e3a52'], depth: 60 },
    ];
    const f = shadowFindings(run(patchesUnderHalo).model);
    expect(f.length).toBeGreaterThan(0);
    expect(f.every((x) => /Meadow/.test(x.subject.name ?? ''))).toBe(true);
  });
});
