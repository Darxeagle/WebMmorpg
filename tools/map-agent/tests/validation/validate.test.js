import { describe, it, expect, beforeEach } from 'vitest';
import { runValidation, validateMap, DEFAULT_OPTIONS } from '../../lib/validation/validate.js';
import { contextFor, clearContextCache, contextCacheSize } from '../../lib/validation/context.js';
import { REPORT_SCHEMA, formatReportText, compareReports, findingToDiagnostic, makeFinding } from '../../lib/validation/report.js';
import { ALL_CHECKS } from '../../lib/validation/checks/index.js';
import { STRICT_PROMOTED } from '../../lib/validation/codes.js';
import { hasErrors, countByLevel } from '../../lib/kernel/diagnostics.js';
import { cleanModel, validate, only, rect, square, territoryOf, ctxOf } from './helpers.js';

beforeEach(() => clearContextCache());

describe('stats', () => {
  it('the report and query summary read the same walkable / obstacle figures (stats.mapStats), and a map that does not compile has none', async () => {
    const { summary } = await import('../../lib/query/inventory.js');
    const model = cleanModel();
    const res = validate(model);
    const ctx = ctxOf(model);
    const s = summary(ctx);
    expect(res.report.stats.walkable).toEqual(s.walkable);
    expect(res.report.stats.obstacles).toEqual(s.obstacles);
    expect(res.report.stats.counts).toMatchObject({ rects: 1, zones: 1, points: 2 });
    const broken = validate(cleanModel(), { territoryError: 'territory.json is missing' }, null);
    expect(broken.report.stats.walkable).toBeUndefined();
  });
});

describe('levels', () => {
  it("'cheap' runs a strict subset (schema, geometry, territory, spawn naming, compile sanity, reachability) and says which", () => {
    const full = validate(cleanModel());
    const cheap = validate(cleanModel(), { level: 'cheap' });
    expect(cheap.report.level).toBe('cheap');
    expect(full.report.level).toBe('full');
    expect(cheap.report.checksRun.length).toBeLessThan(full.report.checksRun.length);
    for (const id of cheap.report.checksRun) expect(full.report.checksRun).toContain(id);
    for (const id of ['schema.shape', 'schema.number_invalid', 'geom.self_intersection', 'terr.zone_outside', 'name.spawn_missing', 'compile.empty_walkable', 'reach.spawn_isolated', 'reach.point_unreachable']) expect(cheap.report.checksRun, id).toContain(id);
    for (const id of ['zone.sample_efficiency', 'cz.fully_shadowed', 'reach.narrow_passage', 'obst.sealed_gap', 'obst.baked_stale', 'zone.free_room']) expect(cheap.report.checksRun, id).not.toContain(id);
    expect(ALL_CHECKS.filter((c) => c.cheap).map((c) => c.id).sort()).toEqual([...cheap.report.checksRun]);
  });

  it('cheap still catches what matters after an edit: a sealed Home, a missing Spawn', () => {
    const model = cleanModel((m) => {
      m.addRect(rect(1200, 1050, 320, 20));
      m.addRect(rect(1200, 1350, 320, 20));
      m.addRect(rect(1050, 1200, 20, 300));
      m.addRect(rect(1350, 1200, 20, 300));
      m.addPoint({ x: 1200, y: 1200 }, 'Hermit Home', 'Home');
      m.points = m.points.filter((p) => p.name !== 'Spawn');
    });
    const res = validate(model, { level: 'cheap' });
    expect(only(res, 'name.spawn_missing')).toHaveLength(1);
    expect(res.report.ok).toBe(false);
  });

  it('unknown level strings fall back to full', () => {
    expect(runValidation(ctxOf(cleanModel()), { level: 'nonsense' }).report.level).toBe('full');
  });
});

describe('strictness: errors block, warnings advise, --strict promotes a chosen set', () => {
  const messy = () =>
    cleanModel((m) => {
      m.addRect(rect(-1400, 1000, 400, 100));
      m.addRect(rect(-1400, 1115, 400, 100)); // sealed gap (warn)
      m.addPoint({ x: -800, y: 600 }, 'Smith Home', 'Home'); // unwalkable point (warn)
      m.addRect(rect(1400, 1400, 100, 100)); // stale baked (warn)
      m.zones[0].kind = ''; // schema.kind_empty (warn, NOT promoted)
    });

  it('without strict nothing blocks; with strict exactly the promoted ids become errors', () => {
    const plain = validate(messy());
    expect(plain.report.ok).toBe(true);
    expect(plain.report.summary.errors).toBe(0);
    const strict = validate(messy(), { strict: true });
    expect(strict.report.ok).toBe(false);
    const promoted = strict.findings.filter((f) => f.strict);
    expect(promoted.length).toBeGreaterThanOrEqual(3);
    for (const f of promoted) {
      expect(STRICT_PROMOTED).toContain(f.id);
      expect(f.severity).toBe('error');
    }
    // not promoted: a plain warning stays a warning
    expect(only(strict, 'schema.kind_empty')[0].severity).toBe('warn');
    // promotion is by id: same finding count either way
    expect(strict.findings).toHaveLength(plain.findings.length);
  });

  it('the strict diagnostic says why it blocks', () => {
    const strict = validate(messy(), { strict: true });
    const d = strict.diagnostics.find((x) => x.code === 'VAL-181');
    expect(d.level).toBe('error');
    expect(d.hint).toContain('blocking because of --strict');
  });

  it('errors that are already errors are not touched, infos never promoted', () => {
    const res = validate(cleanModel((m) => (m.points = [])), { strict: true });
    expect(only(res, 'name.spawn_missing')[0]).not.toHaveProperty('strict', true);
  });
});

describe('the report', () => {
  it('has the documented shape and no timestamps', () => {
    const res = validate(cleanModel((m) => (m.zones[0].kind = '')));
    const r = res.report;
    expect(r.schema).toBe(REPORT_SCHEMA);
    expect(r.schema).toBe('map-validation-report/1');
    expect(r).toMatchObject({ mapId: 'demo', ok: true, level: 'full', strict: false, lint: false });
    expect(r.summary).toMatchObject({ errors: 0, warnings: 1, info: 0, byCheck: { 'schema.kind_empty': 1 } });
    expect(r.inputs).toMatchObject({ padding: 10, minCorridor: 75, decorativePointKinds: ['Tower'], config: null, maxFindingsPerCheck: 50 });
    expect(r.inputs.territory).toMatchObject({ kind: 'rect', spec: 'rect:4000x4000', area: 16000000 });
    expect(r.stats.counts).toMatchObject({ zones: 1, points: 2, rects: 1 });
    expect(r.stats.walkable.components).toBe(1);
    expect(r.checksRun).toEqual([...r.checksRun].sort());
    expect(r.checksSkipped.map((s) => s.id)).toEqual(expect.arrayContaining(['contract.zone_ref_missing', 'lint.cover_ratio']));
    expect(JSON.stringify(r)).not.toMatch(/timing|Date|20\d\d-\d\d-\d\dT/);
    const f = r.findings[0];
    expect(Object.keys(f).sort()).toEqual(['code', 'data', 'fingerprint', 'id', 'location', 'message', 'severity', 'subject', 'suggest']);
  });

  it('is deterministic: the same content gives byte-identical JSON and text, whatever the cache state', () => {
    const messy = () => cleanModel((m) => { m.addRect(rect(1400, 1400, 100, 100)); m.zones[0].kind = ''; m.addPoint({ x: -800, y: 600 }, 'Smith Home', 'Home'); });
    const a = validate(messy(), { strict: true });
    clearContextCache();
    const b = validate(messy(), { strict: true });
    expect(JSON.stringify(a.report)).toBe(JSON.stringify(b.report));
    expect(formatReportText(a.report)).toBe(formatReportText(b.report));
    expect(JSON.stringify(a.diagnostics)).toBe(JSON.stringify(b.diagnostics));
  });

  it('findings are sorted: errors, then warnings, then info; ties by id, subject, position', () => {
    const res = validate(cleanModel((m) => { m.name = ''; m.zones[0].kind = ''; m.points[0].kind = ''; m.addZone(square(-1200, -1200, 30), 'Tiny Camp', 'Camp'); }));
    const rank = { error: 0, warn: 1, info: 2 };
    const sev = res.report.findings.map((f) => rank[f.severity]);
    expect(sev).toEqual([...sev].sort((a, b) => a - b));
    const warns = res.report.findings.filter((f) => f.severity === 'warn').map((f) => f.id);
    expect(warns).toEqual([...warns].sort());
  });

  it('the text form lists errors, warnings and a RESULT line, ASCII only', () => {
    const res = validate(cleanModel((m) => { m.points = m.points.filter((p) => p.name !== 'Spawn'); m.zones[0].kind = ''; }));
    const text = formatReportText(res.report);
    expect(text).toMatch(/^map-validation demo {2}level full {2}padding 10 {2}territory rect:4000x4000 \(16\.0M u\^2\) {2}min-corridor 75/);
    expect(text).toContain('checks: ');
    expect(text).toMatch(/ERRORS \(1\)\n {2}E name\.spawn_missing {2}no point named exactly "Spawn"/);
    expect(text).toMatch(/WARNINGS \(1\)\n {2}W schema\.kind_empty/);
    expect(text).toMatch(/RESULT: FAILED {2}1 error\(s\), 1 warning\(s\), 0 info$/);
    expect(text).toMatch(/^[\x20-\x7e\n]+$/);
  });

  it('the text form limits info lines and says how many more there are', () => {
    // 15 towers outside the territory fold into ONE line; two more info checks make three lines, of which only two are shown
    const model = cleanModel((m) => {
      for (let i = 0; i < 15; i++) m.addPoint({ x: -3000 - i * 10, y: 0 }, `Tower ${i}`, 'Tower');
      m.addPoint({ x: -800, y: 600 }, 'Banner', 'Tower');
      m.addPoint({ x: 300, y: 300 }, 'Hut', 'Home'); // name.home_pattern is info
    });
    const res = validate(model, { extras: { futureKey: 1 } });
    expect(only(res, 'terr.point_outside')).toHaveLength(15);
    const text = formatReportText(res.report, { maxInfo: 2 });
    expect(text).toContain('INFO (');
    expect(text).toContain('more info line(s) in the JSON report');
  });

  it('compareReports tells what an edit fixed and what it introduced', () => {
    const before = validate(cleanModel((m) => { m.zones[0].kind = ''; })).report;
    const after = validate(cleanModel((m) => { m.addPoint({ x: 300, y: 300 }, 'Hut', 'Home'); })).report;
    const diff = compareReports(before, after);
    expect(diff.fixed.map((f) => f.id)).toEqual(['schema.kind_empty']);
    expect(diff.introduced.map((f) => f.id)).toEqual(['name.home_pattern']);
    expect(diff.unchanged).toBe(0);
    expect(compareReports(before, before)).toMatchObject({ fixed: [], introduced: [], unchanged: before.findings.length });
  });
});

describe('diagnostics', () => {
  it('one per listed finding: registered code, level, ASCII message, where with a marker position for located findings', () => {
    const res = validate(cleanModel((m) => { m.addPoint({ x: -800, y: 600 }, 'Smith Home', 'Home'); m.zones[0].kind = ''; }));
    expect(res.diagnostics).toHaveLength(res.report.findings.length);
    const d = res.diagnostics.find((x) => x.code === 'VAL-150');
    expect(d).toMatchObject({ level: 'warn', where: { kind: 'point', name: 'Smith Home', x: -800, y: 600 } });
    expect(d.message).toMatch(/^reach\.point_unwalkable: /);
    expect(d.hint).toContain('move it onto open ground');
    for (const x of res.diagnostics) expect(x.message).toMatch(/^[\x20-\x7e]+$/);
    expect(hasErrors(res.diagnostics)).toBe(false);
    expect(countByLevel(res.diagnostics).warn).toBe(2);
  });

  it('findingToDiagnostic uses the shape kind and id of the subject', () => {
    const f = makeFinding('geom.zero_area', 'covers no area', { subject: { kind: 'zone', id: 'z-1', name: 'Z', index: 3 }, location: { x: 10.4, y: 20.6 } });
    expect(findingToDiagnostic(f)).toMatchObject({ code: 'VAL-011', level: 'error', where: { kind: 'zone', id: 'z-1', name: 'Z', index: 3, x: 10, y: 21 } });
  });

  it('ok is false exactly when there is an error', () => {
    expect(validate(cleanModel()).report.ok).toBe(true);
    expect(validate(cleanModel((m) => (m.name = ''))).report.ok).toBe(false);
  });
});

describe('options', () => {
  it('maxFindingsPerCheck lists the first N and folds the rest into data.more, but the counts stay true', () => {
    const model = cleanModel((m) => { for (let i = 0; i < 10; i++) m.addPoint({ x: 100 + i * 10, y: 300 }, `Marker ${i}`, ''); });
    const res = validate(model, { maxFindingsPerCheck: 3 });
    const shown = res.report.findings.filter((f) => f.id === 'schema.kind_empty');
    expect(shown).toHaveLength(3);
    expect(shown[2].data.more).toBe(7);
    expect(res.report.summary.byCheck['schema.kind_empty']).toBe(10);
    expect(res.report.summary.warnings).toBe(10);
    // the ten findings are ONE diagnostic that carries the true count (not the capped one)
    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0].count).toBe(10);
  });

  it('only / skip select checks by id or prefix.*', () => {
    const model = cleanModel((m) => { m.zones[0].kind = ''; m.name = ''; });
    expect(validate(model, { only: ['schema.*'] }).report.checksRun.every((id) => id.startsWith('schema.'))).toBe(true);
    expect(validate(model, { only: ['schema.kind_empty'] }).report.checksRun).toEqual(['schema.kind_empty']);
    const skipped = validate(model, { skip: ['schema.*', 'zone.free_room'] });
    expect(skipped.report.checksRun.some((id) => id.startsWith('schema.') || id === 'zone.free_room')).toBe(false);
    expect(only(skipped, 'schema.shape')).toHaveLength(0);
  });

  it("severityOverrides can silence ('off'), downgrade or raise a check by id or prefix", () => {
    const model = cleanModel((m) => { m.zones[0].kind = ''; m.addZone(square(-1200, -1200, 100), 'Other Camp', ''); });
    const res = validate(model, { severityOverrides: { 'schema.kind_empty': 'off' } });
    expect(only(res, 'schema.kind_empty')).toHaveLength(0);
    expect(validate(model, { severityOverrides: { 'schema.*': 'info' } }).report.summary).toMatchObject({ warnings: 0, info: 2 });
    expect(validate(model, { severityOverrides: { 'schema.kind_empty': 'error' } }).report.ok).toBe(false);
  });

  it('decorativePointKinds is configurable and echoed in the report inputs', () => {
    const model = cleanModel((m) => m.addPoint({ x: -800, y: 600 }, 'Banner', 'Banner'));
    expect(only(validate(model), 'reach.point_unwalkable')).toHaveLength(1);
    const res = validate(model, { decorativePointKinds: ['Banner', 'Tower'] });
    expect(only(res, 'reach.point_unwalkable')).toHaveLength(0);
    expect(res.report.inputs.decorativePointKinds).toEqual(['Banner', 'Tower']);
  });

  it('minCorridor is echoed and used', () => {
    expect(validate(cleanModel(), { minCorridor: 120 }).report.inputs.minCorridor).toBe(120);
  });

  it('DEFAULT_OPTIONS are the documented decisions', () => {
    expect(DEFAULT_OPTIONS).toMatchObject({ level: 'full', strict: false, lint: false, minCorridor: 75, maxFindingsPerCheck: 50, decorativePointKinds: ['Tower'] });
  });
});

describe('robustness', () => {
  it('a check that throws becomes one VAL-099 error finding; the other checks still run', () => {
    const real = ctxOf(cleanModel());
    const fake = Object.create(real);
    Object.defineProperty(fake, 'shapes', { get() { throw new Error('boom'); } });
    const { findings, report } = runValidation(fake, { only: ['schema.*', 'name.*'] });
    const crashed = findings.filter((f) => f.id === 'validation.check_crashed');
    expect(crashed.length).toBeGreaterThan(0);
    expect(crashed[0]).toMatchObject({ code: 'VAL-099', severity: 'error' });
    expect(crashed[0].message).toContain('boom');
    expect(report.ok).toBe(false);
    expect(report.checksRun).toContain('name.spawn_missing');
  });

  it('a map that cannot be compiled (non-finite coordinate) does not hang or crash: schema.number_invalid explains it', () => {
    const res = validate(cleanModel((m) => { m.obstacleRects[0].centerX = Infinity; }));
    expect(only(res, 'schema.number_invalid')).toHaveLength(1);
    expect(res.findings.some((f) => f.id === 'validation.check_crashed')).toBe(false);
    expect(only(res, 'compile.throws')).toHaveLength(0);
    expect(res.report.ok).toBe(false);
  });
});

describe('the cached context', () => {
  it('is shared for identical content and rebuilt when the map changes', () => {
    const model = cleanModel();
    const a = contextFor(model, territoryOf(), { mapId: 'demo' });
    expect(contextFor(model, territoryOf(), { mapId: 'demo' })).toBe(a);
    expect(contextFor(cleanModel(), territoryOf(), { mapId: 'demo' })).toBe(a); // equal content, another model object
    model.points[0].x = 5;
    expect(contextFor(model, territoryOf(), { mapId: 'demo' })).not.toBe(a);
    expect(contextFor(cleanModel(), territoryOf('rect:4000x4001'), { mapId: 'demo' })).not.toBe(a);
  });

  it('is an immutable snapshot: editing the live model afterwards does not leak into it', () => {
    const model = cleanModel();
    const ctx = contextFor(model, territoryOf());
    const before = JSON.stringify(ctx.model.toJSON());
    model.obstacleRects[0].width = 1;
    model.points.length = 0;
    expect(JSON.stringify(ctx.model.toJSON())).toBe(before);
    expect(ctx.spawn).not.toBeNull();
  });

  it('computes the bake once: walkable, obstacles and reach are memoised', () => {
    const ctx = ctxOf(cleanModel());
    expect(ctx.built).toBe(ctx.built);
    expect(ctx.walkable).toBe(ctx.walkable);
    expect(ctx.reach).toBe(ctx.reach);
    expect(ctx.eroded(5)).toBe(ctx.eroded(5));
  });

  it('keeps a bounded number of contexts', () => {
    for (let i = 0; i < 10; i++) contextFor(cleanModel((m) => (m.points[0].x = i)), territoryOf());
    expect(contextCacheSize()).toBeLessThanOrEqual(6);
  });

  it('validateMap with a missing territory still runs the checks that do not need one', () => {
    const res = validateMap(cleanModel(), null, { mapId: 'demo' });
    expect(res.report.inputs.territory).toBeNull();
    expect(res.report.checksRun).toContain('name.spawn_missing');
    expect(res.report.checksRun).not.toContain('reach.spawn_isolated');
  });
});
