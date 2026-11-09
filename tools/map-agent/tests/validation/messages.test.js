// Pilot pass H2-B: messages that must be specific (stale bake says "compile", a non-unique name says which one) and the validate summary.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { cleanModel, validate, only, rect, square } from './helpers.js';
import { reportSummary } from '../../lib/validation/report.js';
import { SUMMARY_MAX_CHARS } from '../../lib/query/summary.js';
import { makeCli } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';
import { fillDemo } from '../helpers/fixtures.js';

describe('obst.baked_stale says what to run (pilot F16)', () => {
  const staleModel = () => cleanModel((m) => m.addRect(rect(1400, 1400, 100, 100))); // an obstacle edit after the bake

  it('the message and the hint say "compile"', () => {
    const f = only(validate(staleModel()), 'obst.baked_stale')[0];
    expect(f.message).toContain('Run "compile <map>"');
    expect(f.suggest.text).toContain('compile');
    expect(f.message).not.toContain('--strict'); // without --strict nothing more to explain
  });

  it('under --strict it also says the error is the expected state right after obstacle edits until compile runs', () => {
    const res = validate(staleModel(), { strict: true });
    const f = only(res, 'obst.baked_stale')[0];
    expect(f).toMatchObject({ severity: 'error', strict: true });
    expect(f.message).toContain('--strict makes this an error');
    expect(f.message).toContain('expected state right after obstacle edits until compile runs');
    expect(f.message).toMatch(/^[\x20-\x7e]+$/);
    const d = res.diagnostics.find((x) => x.code === 'VAL-180');
    expect(d.message).toContain('compile');
    expect(d.hint).toContain('blocking because of --strict');
  });
});

describe('a name that is not unique says which shape it means (pilot F21)', () => {
  const woodpiles = () => cleanModel((m) => {
    m.addRect(rect(-1400, 1000, 400, 100)).name = 'Woodpile';
    m.addRect(rect(-1400, 1115, 400, 100)).name = 'Woodpile'; // 15 apart: sealed
  });

  it('obst.sealed_gap names both obstacles with index, id and position when their names are the same', () => {
    const res = validate(woodpiles());
    const f = only(res, 'obst.sealed_gap')[0];
    const ids = res.findings && woodpilesIds(woodpiles());
    expect(f.data.obstacles).toHaveLength(2);
    for (const label of f.data.obstacles) {
      expect(label).toMatch(/^rect "Woodpile" \(#\d+, id [0-9a-f]{8}, at -?\d+,-?\d+\)$/);
    }
    expect(f.data.obstacles[0]).not.toBe(f.data.obstacles[1]);
    expect(f.message).toContain('id ');
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(f.message).toContain(id.slice(0, 8));
  });

  it('unique names stay as they are', () => {
    const model = cleanModel((m) => {
      m.addRect(rect(-1400, 1000, 400, 100)).name = 'Woodpile';
      m.addRect(rect(-1400, 1115, 400, 100)).name = 'Stack';
    });
    const f = only(validate(model), 'obst.sealed_gap')[0];
    expect(f.data.obstacles).toEqual(['rect "Stack"', 'rect "Woodpile"']);
    expect(f.message).not.toContain('id ');
  });

  it('a finding about a shape whose name another shape of its kind also carries gets index, id and position appended', () => {
    const model = cleanModel((m) => {
      m.addZone(square(-1200, -1200, 100), 'Camp B', 'Camp');
      m.addZone(square(-1200, -1200, 30), 'Camp B', 'Camp'); // the same name again, and tiny: zone.min_area / zone.free_room fire for it
    });
    const res = validate(model);
    const byIndex = only(res, 'zone.min_area').filter((f) => f.subject.name === 'Camp B');
    expect(byIndex.length).toBeGreaterThan(0);
    for (const f of byIndex) {
      expect(f.message).toMatch(/\[the name is not unique: zone #\d+, id [0-9a-f]{8}, at -?\d+,-?\d+\]$/);
      expect(f.message).toContain(f.subject.id.slice(0, 8));
    }
    // the same message of a uniquely named zone is untouched
    const unique = validate(cleanModel((m) => m.addZone(square(-1200, -1200, 30), 'Camp C', 'Camp')));
    expect(only(unique, 'zone.min_area')[0].message).not.toContain('not unique');
  });

  it('the diagnostics carry the longer message too, ASCII only', () => {
    const res = validate(woodpiles());
    const d = res.diagnostics.find((x) => x.code === 'VAL-181');
    expect(d.message).toMatch(/^[\x20-\x7e]+$/);
    expect(d.message).toContain('Woodpile');
    expect(d.message).toContain('id ');
  });
});

function woodpilesIds(model) {
  return model.obstacleRects.filter((r) => r.name === 'Woodpile').map((r) => r.id);
}

describe('the validate summary (pilot F6)', () => {
  it('says ok, the counts by level, the headline numbers and the first lines with coordinates', () => {
    const res = validate(cleanModel((m) => { m.name = ''; m.zones[0].kind = ''; m.addPoint({ x: -800, y: 600 }, 'Smith Home', 'Home'); }));
    const s = reportSummary(res.report);
    expect(s).toMatchObject({ ok: false, level: 'full', strict: false, errors: 1, warnings: 2, info: 0, moreLines: 0 });
    expect(s.top.map((t) => [t.level, t.id])).toEqual([['error', 'schema.shape'], ['warn', 'reach.point_unwalkable'], ['warn', 'schema.kind_empty']]);
    expect(s.top.find((t) => t.id === 'reach.point_unwalkable').at).toBe('-800,600');
    expect(s.byCheck).toMatchObject({ 'schema.shape': 1, 'reach.point_unwalkable': 1 });
    expect(s.walkablePct).toBeGreaterThan(90);
    expect(JSON.stringify(s).length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
  });

  it('a noisy map: ONE entry per group with its count, at most 12 lines, small however many findings there are', () => {
    const res = validate(cleanModel((m) => {
      for (let i = 0; i < 40; i++) m.addColorZone(square(-3000 - i * 50, 0, 40), '#445566'); // 40 x terr.colorzone_outside
      for (let i = 0; i < 30; i++) m.addPoint({ x: 100 + i * 5, y: 300 }, `Marker ${i}`, ''); // 30 x schema.kind_empty
    }));
    const s = reportSummary(res.report);
    const outside = s.top.find((t) => t.id === 'terr.colorzone_outside');
    expect(outside.count).toBe(40);
    expect(s.top.find((t) => t.id === 'schema.kind_empty').count).toBe(30);
    expect(s.top.length).toBeLessThanOrEqual(12);
    expect(JSON.stringify(s).length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
  });
});

describe('the validate command returns the summary inline, even when the report spills to a file', () => {
  it('result.summary has the verdict; result.counts keeps the complete counts; a spilled envelope keeps the summary', async () => {
    const dirs = tempRoots();
    const cli = await makeCli(dirs, { maxInline: 3000 });
    expect((await cli('init', 'demo', '--territory', 'rect:4000x4000')).exitCode).toBe(0);
    fillDemo(dirs, 'demo', (model) => {
      for (let i = 0; i < 60; i++) model.addPoint({ x: 100 + i * 5, y: 300 }, `Marker ${i}`, '');
    });
    const res = await cli('validate', 'demo');
    const result = res.envelope.result;
    expect(result.truncated).toBe(true); // the full report is in out/last-result.json ...
    expect(result.summary).toMatchObject({ ok: true, errors: 0 }); // ... but the verdict is not
    expect(result.summary.warnings).toBeGreaterThan(50);
    expect(result.summary.top.length).toBeGreaterThan(0);
    expect(fs.existsSync(result.path)).toBe(true);
    const full = JSON.parse(fs.readFileSync(result.path, 'utf8')).result;
    expect(full.counts.byCheck['schema.kind_empty']).toBe(60);
    expect(path.basename(result.path)).toBe('last-result.json');
  });
});
