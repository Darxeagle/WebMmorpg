// Noise control (pilot F4): a check that fires for many shapes is ONE diagnostic / text line (true count, worst place, up to three more
// places); the JSON findings stay complete, severities of real problems do not change, the base ground wash is not "partly shadowed".

import { describe, it, expect } from 'vitest';
import { aggregateFindings, diagnosticsOf, formatReportText, AGGREGATE_FROM, AGGREGATE_EXAMPLES, makeFinding } from '../../lib/validation/report.js';
import { cleanModel, validate, only, rect, square } from './helpers.js';

/** `offsets.length` colour zone pairs: zone A, then a later zone B shifted by `offset`, so A keeps offset% visible (5..30 = "partly shadowed"). */
function shadowedPairs(m, offsets) {
  offsets.forEach((offset, i) => {
    const x = -1600 + i * 300;
    m.addColorZone(square(x, 1000, 50), '#aa3333');
    m.addColorZone(square(x + offset, 1000, 50), '#33aa33'); // hides (100 - offset)% of A
  });
}

describe('many findings of one check are ONE diagnostic', () => {
  it(`from ${AGGREGATE_FROM} findings of a check: one diagnostic with the true count, the worst place and up to ${AGGREGATE_EXAMPLES} more places; severity unchanged`, () => {
    const offsets = [25, 10, 20, 15, 28, 12]; // visible 25, 10, 20, 15, 28, 12 %: the worst is the 10 % one (second pair)
    const res = validate(cleanModel((m) => shadowedPairs(m, offsets)));
    expect(only(res, 'cz.partly_shadowed')).toHaveLength(6);
    const agg = res.diagnostics.filter((d) => d.code === 'VAL-171');
    expect(agg).toHaveLength(1);
    expect(agg[0]).toMatchObject({ level: 'info', count: 6 });
    expect(agg[0].message).toMatch(/^cz\.partly_shadowed x6: .*only 10% of it stays visible/);
    expect(agg[0].where).toMatchObject({ kind: 'colorZone', x: -1300 + 0, y: 1000 }); // the worst: second pair, centred (-1600 + 300, 1000)
    expect(agg[0].examples).toHaveLength(AGGREGATE_EXAMPLES);
    expect(agg[0].examples.every((w) => Number.isFinite(w.x) && Number.isFinite(w.y))).toBe(true);
    // the JSON report still lists every finding and the summary counts are the true ones
    expect(res.report.findings.filter((f) => f.id === 'cz.partly_shadowed')).toHaveLength(6);
    expect(res.report.summary.byCheck['cz.partly_shadowed']).toBe(6);
    expect(res.report.aggregated.find((a) => a.id === 'cz.partly_shadowed')).toMatchObject({ count: 6, severity: 'info' });
  });

  it('below the threshold every finding keeps its own diagnostic', () => {
    const res = validate(cleanModel((m) => shadowedPairs(m, [25, 10, 20])));
    expect(only(res, 'cz.partly_shadowed')).toHaveLength(3);
    expect(res.diagnostics.filter((d) => d.code === 'VAL-171')).toHaveLength(3);
    expect(res.diagnostics.some((d) => d.count !== undefined)).toBe(false);
    expect(res.report.aggregated).toEqual([]);
  });

  it('ground paint over the territory edge is ONE info from two shapes on (never one line per shape)', () => {
    const res = validate(cleanModel((m) => {
      m.addColorZone(square(2000, 0, 300), '#445566'); // half outside
      m.addColorZone(square(0, 2000, 300), '#445566');
      m.addColorZone(square(-2000, 0, 400), '#778899');
    }));
    expect(only(res, 'terr.colorzone_outside')).toHaveLength(3);
    const agg = res.diagnostics.filter((d) => d.code === 'VAL-122');
    expect(agg).toHaveLength(1);
    expect(agg[0]).toMatchObject({ level: 'info', count: 3 });
    // the worst is the one with the most paint outside (the 800x800 square): its centre is (-2000, 0)
    expect(agg[0].where).toMatchObject({ x: -2000, y: 0 });
    expect(agg[0].examples).toHaveLength(2);
    // ... but a single one stays a plain finding
    const one = validate(cleanModel((m) => m.addColorZone(square(2000, 0, 300), '#445566')));
    expect(one.diagnostics.filter((d) => d.code === 'VAL-122')[0].count).toBeUndefined();
  });

  it('errors fold too and stay errors; the report is still not ok', () => {
    const res = validate(cleanModel((m) => { for (let i = 0; i < 5; i++) m.addZone(square(3000 + i * 400, 0, 100), `Gone ${i}`, 'Camp'); }));
    const agg = res.diagnostics.filter((d) => d.code === 'VAL-121');
    expect(agg).toHaveLength(1);
    expect(agg[0]).toMatchObject({ level: 'error', count: 5 });
    expect(res.report.ok).toBe(false);
    expect(res.report.summary.byCheck['terr.zone_outside']).toBe(5);
  });

  it('a strict-promoted group is one error diagnostic that says it blocks because of --strict', () => {
    const model = cleanModel((m) => {
      for (let i = 0; i < 5; i++) {
        m.addRect(rect(-1400 + i * 500, 1000, 400, 100));
        m.addRect(rect(-1400 + i * 500, 1000 + 100 + 15 + (i === 2 ? -5 : 0), 400, 100)); // gaps of 15 (and 10: the worst)
      }
    });
    const plain = validate(model);
    expect(plain.diagnostics.filter((d) => d.code === 'VAL-181')).toHaveLength(1);
    expect(plain.diagnostics.find((d) => d.code === 'VAL-181').level).toBe('warn');
    const strict = validate(model, { strict: true });
    const agg = strict.diagnostics.find((d) => d.code === 'VAL-181');
    expect(agg).toMatchObject({ level: 'error', count: 5 });
    expect(agg.hint).toContain('blocking because of --strict');
    expect(agg.where.x).toBeCloseTo(-400, -2); // the narrowest gap (i = 2) is the worst: around x = -400
    expect(strict.report.aggregated.find((a) => a.id === 'obst.sealed_gap').strict).toBe(true);
  });

  it('the text form has one line per group with the count, the worst message and the other places', () => {
    const res = validate(cleanModel((m) => shadowedPairs(m, [25, 10, 20, 15, 28, 12])));
    const text = formatReportText(res.report);
    const lines = text.split('\n').filter((l) => l.includes('cz.partly_shadowed'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^ {2}I cz\.partly_shadowed x6 \(-?\d+,-?\d+\) {2}worst: .*only 10% of it stays visible.* {2}also at -?\d+,-?\d+; -?\d+,-?\d+; -?\d+,-?\d+$/);
    expect(text).toMatch(/INFO \(6\)/); // the header keeps the true number of findings
  });

  it('is deterministic: the same map gives the same aggregates and diagnostics', () => {
    const a = validate(cleanModel((m) => shadowedPairs(m, [25, 10, 20, 15, 28, 12])));
    const b = validate(cleanModel((m) => shadowedPairs(m, [25, 10, 20, 15, 28, 12])));
    expect(JSON.stringify(a.report.aggregated)).toBe(JSON.stringify(b.report.aggregated));
    expect(JSON.stringify(a.diagnostics)).toBe(JSON.stringify(b.diagnostics));
  });
});

describe('aggregateFindings / diagnosticsOf (library)', () => {
  const finding = (id, i, weight) => makeFinding(id, `finding ${i}`, { subject: { kind: 'point', name: `P${i}`, index: i }, location: { x: i, y: 0 }, ...(weight === undefined ? {} : { weight }) });

  it('the worst finding has the highest weight (ties: the first); without weights it is the first', () => {
    const fs = [0, 1, 2, 3, 4].map((i) => finding('schema.kind_empty', i, i === 3 ? 9 : 1));
    const [a] = aggregateFindings(fs);
    expect(a.worst.message).toBe('finding 3');
    expect(a.examples.map((e) => e.subject.name)).toEqual(['P0', 'P1', 'P2']); // equal weights keep their order
    const [b] = aggregateFindings([0, 1, 2, 3, 4].map((i) => finding('schema.kind_empty', i)));
    expect(b.worst.message).toBe('finding 0');
  });

  it('a group is one diagnostic placed where its first finding is; other checks keep their order', () => {
    const fs = [finding('schema.kind_empty', 0), finding('name.empty', 1), finding('schema.kind_empty', 2), finding('schema.kind_empty', 3), finding('schema.kind_empty', 4)];
    const diags = diagnosticsOf(fs, aggregateFindings(fs));
    expect(diags.map((d) => d.code)).toEqual(['VAL-104', 'VAL-131']);
    expect(diags[0].count).toBe(4);
  });
});

describe('the base ground wash is not "partly shadowed"', () => {
  it('the first blanket over most of the territory is exempt; a partly hidden detail zone still is reported', () => {
    // cleanModel paints one wash exactly over the territory; this overlay hides 90% of it
    const res = validate(cleanModel((m) => {
      m.addColorZone(square(0, 0, 1900), '#2a3a20');
      shadowedPairs(m, [10]);
    }));
    const partly = only(res, 'cz.partly_shadowed');
    expect(partly).toHaveLength(1); // the detail pair, not the wash
    expect(partly[0].location.y).toBe(1000);
  });

  it('a second blanket is not exempt, and a wash that is (nearly) completely hidden is still cz.fully_shadowed', () => {
    const second = validate(cleanModel((m) => {
      m.addColorZone(square(0, 0, 2000), '#2a3a20'); // a second blanket: hides the wash completely
      m.addColorZone(square(0, 0, 1700), '#3a4a30'); // ... and is itself hidden 72% by this one
    }));
    expect(only(second, 'cz.fully_shadowed').map((f) => f.subject.index)).toEqual([0]); // the wash: exempt from "partly", not from "fully"
    expect(only(second, 'cz.partly_shadowed')).toHaveLength(1);
    expect(only(second, 'cz.partly_shadowed')[0].message).toContain('colour zone #1'); // the second blanket is no wash
  });

  it('roads and small zones are never washes', () => {
    const res = validate(cleanModel((m) => {
      m.colorZones.length = 0; // no wash at all: the first zone is a small patch that a later one hides 80% of
      shadowedPairs(m, [20]);
    }));
    expect(only(res, 'cz.partly_shadowed')).toHaveLength(1);
  });
});
