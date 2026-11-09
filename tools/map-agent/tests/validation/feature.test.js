// H4 (F4): a validation finding about a shape that an op made names the FEATURE (the tag path of its ops-owned group) in `subject.feature`, in `where.feature` of the
// diagnostic, and at the end of the message; loose shapes are left as they were.

import { describe, it, expect } from 'vitest';
import { engine } from '../ops/helpers.js';
import { Territory } from '../../lib/territory/Territory.js';
import { validateMap } from '../../lib/validation/validate.js';
import { formatReportText } from '../../lib/validation/report.js';

const RECT = Territory.fromSpec('rect:4000x4000');
const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6b6340', name: 'Ground wash' };
const run = (ops) => {
  const out = engine(ops, { territory: RECT, policy: 'warn' });
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};

describe('findings name the feature of the shape they are about', () => {
  it('a top-level feature: subject.feature, the message suffix and where.feature of the diagnostic', () => {
    const out = run([WASH, { op: 'rect.add', as: 'crate', cx: 1990, cy: 0, w: 200, h: 60, color: '#7b7468', name: 'Crate' }]);
    const res = validateMap(out.model, RECT, { mapId: 'demo' });
    const f = res.findings.find((x) => x.id === 'terr.obstacle_outside');
    expect(f.subject.feature).toBe('crate');
    expect(f.message).toMatch(/\[feature: crate\]$/);
    const d = res.diagnostics.find((x) => x.message.startsWith('terr.obstacle_outside'));
    expect(d.where.feature).toBe('crate');
    expect(formatReportText(res.report)).toContain('[feature: crate]');
  });

  it('a child feature of a composite names the whole tag path (the part), so the agent sees both the part and the op to edit', () => {
    const out = run([
      WASH,
      { op: 'paint.patches', as: 'forest', area: { type: 'ellipse', cx: 0, cy: 0, rx: 400, ry: 300 }, palette: ['#2f3a22', '#364529'], cell: [100, 160], accents: { count: 12, size: [20, 40] } },
      { op: 'colorZone.add', as: 'lid', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 600, ry: 500 }, color: '#445566', name: 'Lid' },
    ]);
    const res = validateMap(out.model, RECT, { mapId: 'demo' });
    const hidden = res.findings.filter((x) => x.id === 'cz.fully_shadowed');
    expect(hidden.length).toBeGreaterThan(5);
    expect(new Set(hidden.map((f) => f.subject.feature))).toEqual(new Set(['forest', 'forest~accents']));
    for (const f of hidden) expect(f.message).toContain(`[feature: ${f.subject.feature}]`);
    expect(hidden.some((f) => f.subject.name === 'Lid')).toBe(false); // the lid itself is a feature that nobody hides
  });

  it('a loose shape (no ops-owned group) is reported exactly as before: no feature on the subject, none in the message', () => {
    const out = run([WASH]);
    const model = out.model;
    model.addRect({ centerX: 1990, centerY: 0, width: 200, height: 60, rotationDeg: 0 });
    const res = validateMap(model, RECT, { mapId: 'demo' });
    const f = res.findings.find((x) => x.id === 'terr.obstacle_outside');
    expect(f.subject).not.toHaveProperty('feature');
    expect(f.message).not.toMatch(/feature:/);
    expect(res.diagnostics.find((x) => x.message.startsWith('terr.obstacle_outside')).where).not.toHaveProperty('feature');
  });

  it('an aggregated group carries the feature of its worst finding and of its examples', () => {
    const rocks = Array.from({ length: 5 }, (_, i) => ({ op: 'rect.add', as: `crate-${i}`, cx: 1990, cy: -800 + i * 400, w: 200, h: 60, color: '#7b7468' }));
    const res = validateMap(run([WASH, ...rocks]).model, RECT, { mapId: 'demo' });
    const agg = res.diagnostics.find((d) => d.message.startsWith('terr.obstacle_outside x5'));
    expect(agg.where.feature).toMatch(/^crate-\d$/);
    expect(agg.examples.every((e) => /^crate-\d$/.test(e.feature))).toBe(true);
    expect(agg.message).toMatch(/\[feature: crate-\d\]/);
  });

  it('the finding fingerprint does not change (a report of the same map before and after still compares)', () => {
    const out = run([WASH, { op: 'rect.add', as: 'crate', cx: 1990, cy: 0, w: 200, h: 60, color: '#7b7468' }]);
    const f = validateMap(out.model, RECT, { mapId: 'demo' }).findings.find((x) => x.id === 'terr.obstacle_outside');
    expect(f.fingerprint).toBe(`terr.obstacle_outside|${f.subject.id}|${f.location.x},${f.location.y}`);
  });
});
