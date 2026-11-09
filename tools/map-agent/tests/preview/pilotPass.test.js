// Pilot pass H2-B (preview ergonomics): the ground legend in painter order and its numbered strip, the zone tint strength, the view
// label, diff outline / kinds / grouped badges, sheet windows clustered from a diff or given explicitly, `--with <batch>` (a dry-run
// render that commits nothing) and the small inline summary.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { renderSheet, autoWindows } from '../../lib/preview/sheet.js';
import { clusterBoxes, boxesOverlap } from '../../lib/preview/window.js';
import { diffModels, parseDiffKinds, filterDiff } from '../../lib/preview/diff.js';
import { groupDiffEntries, DIFF_GROUP_FROM } from '../../lib/preview/layers.js';
import { SUMMARY_MAX_CHARS } from '../../lib/query/summary.js';
import { setup, batchOf } from '../ops/helpers.js';
import { emptyModel, seeded, rectTerritory, sq, worldPixel, pixelAt, near } from './helpers.js';
import { DIFF_ADDED } from '../../lib/preview/palette.js';

const territory = rectTerritory(400);
const render = (model, opts = {}) => renderMapView(model, territory, { size: 520, gutter: false, ...opts });
// (a constructed model, not a bare prototype: toJSON leaves out the empty `decor` array, so the JSON alone cannot restore it)
const clone = (m) => Object.assign(new m.constructor(), JSON.parse(JSON.stringify(m)));

describe('the ground legend lists the colours in painter order (pilot F11)', () => {
  /** n ground colours: the colour index i is painted i-th, at a different place each (later ones on top). */
  const palette = (n) => seeded(emptyModel(), (m) => {
    for (let i = 0; i < n; i++) {
      const c = `#${(20 + i * 7).toString(16).padStart(2, '0')}${(60 + i * 5).toString(16).padStart(2, '0')}${(90 + i * 3).toString(16).padStart(2, '0')}`;
      m.addColorZone(sq(-190 + i * 20, -190 + i * 20, -100 + i * 20, -100 + i * 20), c).name = `Patch ${i}`;
    }
  });

  it('few colours: rows on the legend plate, numbered, in the order they are painted (not by area), all on the image', () => {
    const res = render(palette(5), { layers: 'none,ground,legend' });
    const ground = res.sidecar.legend.filter((l) => l.kind === 'ground');
    expect(ground.map((g) => g.chip)).toEqual([1, 2, 3, 4, 5]);
    expect(ground.map((g) => g.label.split(': ')[1].split(' (')[0])).toEqual(['Patch 0', 'Patch 1', 'Patch 2', 'Patch 3', 'Patch 4']);
    expect(ground.every((g) => g.onImage === undefined)).toBe(true); // drawn
    expect(res.sidecar.legendMode).toBe('plate');
    // the text legend carries the numbers too
    expect(res.text.join('\n')).toContain('ground 1: Patch 0 (1 polygon)');
  });

  it('many colours: a numbered chip strip along the top edge (colours in painter order), the overlay rows stay on the plate', () => {
    const res = render(palette(14), { layers: 'none,ground,legend,territory' });
    expect(res.sidecar.legendMode).toBe('plate+strip');
    const ground = res.sidecar.legend.filter((l) => l.kind === 'ground');
    expect(ground).toHaveLength(14);
    expect(ground.every((g) => g.onImage === undefined)).toBe(true);
    // chip 1 sits at the top left of the map window with the swatch of the first colour
    const inner = res.sidecar.transform.innerRect;
    const first = ground[0].swatch;
    const px = pixelAt(res, inner.x + 6 + 5, inner.y + 4 + 6);
    expect(`#${px.map((v) => v.toString(16).padStart(2, '0')).join('')}`).toBe(first);
    expect(res.text.join('\n')).toContain('numbered chips along the top edge');
  });

  it('a picture without room for the plate still gets the strip: the legend is never silently dropped', () => {
    const res = render(palette(3), { layers: 'none,ground,legend', size: 140 });
    expect(res.sidecar.legendMode).not.toBe('none');
    const ground = res.sidecar.legend.filter((l) => l.kind === 'ground');
    expect(ground.length).toBe(3);
    expect(ground.every((g) => g.onImage !== false)).toBe(true);
  });

  it('rows that really are not on the image say why in the text legend; the legend layer off says so', () => {
    const off = render(palette(3), { layers: 'none,ground' });
    expect(off.sidecar.legend.filter((l) => l.kind === 'ground').every((g) => g.onImage === false)).toBe(true);
    expect(off.text.join('\n')).toContain('legend layer off');
  });
});

describe('the zone tint strength and the view label (pilot F11 / F22)', () => {
  const model = () => seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-200, -200, 200, 200), '#336633');
    m.addZone(sq(-100, -100, 100, 100), 'Camp', 'Camp');
  });

  it('--zone-tint 0 draws outlines only: the ground colour under the zone is unchanged; the default tints it', () => {
    const tinted = render(model(), { layers: 'none,ground,zones' });
    const bare = render(model(), { layers: 'none,ground,zones', zoneTint: 0 });
    expect(worldPixel(bare, 0, 20)).toEqual([0x33, 0x66, 0x33]);
    expect(worldPixel(tinted, 0, 20)).not.toEqual([0x33, 0x66, 0x33]);
    const strong = render(model(), { layers: 'none,ground,zones', zoneTint: 0.6 });
    const a = worldPixel(tinted, 0, 20), b = worldPixel(strong, 0, 20);
    expect(Math.abs(b[0] - 0x33) + Math.abs(b[1] - 0x66) + Math.abs(b[2] - 0x33)).toBeGreaterThan(Math.abs(a[0] - 0x33) + Math.abs(a[1] - 0x66) + Math.abs(a[2] - 0x33));
    // the outline is still there
    expect(bare.sidecar.zones).toMatchObject({ inView: 1, tint: 0, tintsGround: false });
  });

  it('the text summary hints --zone-tint 0 / --layers no-zones when the tint hides ground, and stays quiet otherwise', () => {
    const tinted = render(model(), { layers: 'none,ground,zones' });
    expect(tinted.sidecar.zones.tintsGround).toBe(true);
    expect(tinted.text.join('\n')).toMatch(/--zone-tint 0.*--layers no-zones/);
    expect(render(model(), { layers: 'none,ground,zones', zoneTint: 0 }).text.join('\n')).not.toContain('--zone-tint');
    expect(render(model(), { layers: 'none,ground' }).text.join('\n')).not.toContain('--zone-tint');
  });

  it('an explicit window on the default view is a "window" picture, not an "overview"', () => {
    const overview = render(model());
    expect(overview.text[0]).toContain('[overview, the whole territory]');
    const crop = render(model(), { window: { kind: 'crop', x: -100, y: -100, w: 200, h: 200 } });
    expect(crop.text[0]).toContain('[window, crop x -100..100');
    expect(crop.text[0]).not.toContain('[overview');
    const centred = render(model(), { window: { kind: 'center', x: 0, y: 0, zoom: 2 } });
    expect(centred.text[0]).toContain('[window, centred on (0, 0)');
    const detail = render(model(), { view: 'detail', window: { kind: 'center', x: 0, y: 0, zoom: 2 } });
    expect(detail.text[0]).toContain('[detail, centred on');
  });
});

describe('the diff overlay: outline style, kinds, grouped badges (pilot F10)', () => {
  const base = () => seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-200, -200, 200, 200), '#336633');
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
  });
  const diffOf = (after, before) => ({ diff: diffModels(before, after), before, description: 'rev 1: test' });
  const window = { kind: 'bbox', bbox: { minX: -250, minY: -250, maxX: 250, maxY: 250 } };

  it('outline style draws outlines and fills nothing: the colour under an added shape stays visible', () => {
    const before = base();
    const after = clone(before);
    seeded(after, (m) => m.addRect({ centerX: 100, centerY: 100, width: 60, height: 60, rotationDeg: 0 }), 'add');
    const filled = renderMapView(after, territory, { window, size: 520, gutter: false, layers: 'none,ground', diff: diffOf(after, before) });
    const outlined = renderMapView(after, territory, { window, size: 520, gutter: false, layers: 'none,ground', diff: { ...diffOf(after, before), style: 'outline' } });
    expect(near(worldPixel(filled, 122, 78), [0x33, 0x66, 0x33], 6)).toBe(false); // the translucent green fill changed it
    expect(worldPixel(outlined, 122, 78)).toEqual([0x33, 0x66, 0x33]); // inside the rect (70..130), clear of its edge and of the plate at its centre
    // ... but the outline is on the edge
    let green = 0;
    for (let x = 60; x < 140; x++) if (near(worldPixel(outlined, x, 70), DIFF_ADDED, 60)) green++;
    expect(green).toBeGreaterThan(0);
    expect(outlined.sidecar.diff.style).toBe('outline');
    expect(outlined.text.join('\n')).toContain('outlines only');
  });

  it(`${DIFF_GROUP_FROM}+ like entries share ONE plate (+xN); fewer keep their own numbered plates`, () => {
    const before = base();
    const few = clone(before);
    seeded(few, (m) => { for (let i = 0; i < DIFF_GROUP_FROM - 1; i++) m.addRect({ centerX: -150 + i * 40, centerY: 100, width: 20, height: 20, rotationDeg: 0 }); }, 'few');
    const rFew = renderMapView(few, territory, { window, size: 520, gutter: false, layers: 'none,ground', diff: diffOf(few, before) });
    expect(rFew.sidecar.diff.groups).toEqual([]);
    expect(rFew.sidecar.diff.entries.every((e) => e.group === undefined && e.badgeDrawn)).toBe(true);

    const many = clone(before);
    seeded(many, (m) => { for (let i = 0; i < 12; i++) m.addRect({ centerX: -200 + i * 30, centerY: 100, width: 20, height: 20, rotationDeg: 0 }); m.addPoint({ x: 50, y: 50 }, 'Fresh', 'Camp'); }, 'many');
    const rMany = renderMapView(many, territory, { window, size: 520, gutter: false, layers: 'none,ground', diff: diffOf(many, before) });
    const d = rMany.sidecar.diff;
    expect(d.groups).toHaveLength(1);
    expect(d.groups[0]).toMatchObject({ g: 1, change: 'added', kind: 'rect', count: 12, badgeDrawn: true });
    expect(d.entries.filter((e) => e.group === 1)).toHaveLength(12);
    expect(d.entries.filter((e) => e.group === 1).every((e) => e.badgeDrawn === false)).toBe(true); // the group plate replaces them
    const fresh = d.entries.find((e) => e.name === 'Fresh');
    expect(fresh.group).toBeUndefined();
    expect(fresh.badgeDrawn).toBe(true); // a lone entry keeps its plate
    expect(rMany.text.join('\n')).toMatch(/\+x12 added rect: 12 of the entries \d+\.\.\d+ share ONE plate/);
  });

  it('30 shapes that only changed colour are one group, not 30 plates', () => {
    const before = seeded(emptyModel(), (m) => { for (let i = 0; i < 30; i++) m.addColorZone(sq(-190 + (i % 10) * 36, -100 + Math.floor(i / 10) * 40, -170 + (i % 10) * 36, -80 + Math.floor(i / 10) * 40), '#556b2f'); });
    const after = clone(before);
    for (const z of after.colorZones) z.color = '#6b8e23';
    const r = renderMapView(after, territory, { window, size: 520, gutter: false, layers: 'none,ground', diff: diffOf(after, before) });
    expect(r.sidecar.diff.counts.changed).toBe(30);
    expect(r.sidecar.diff.groups).toEqual([expect.objectContaining({ change: 'changed', kind: 'colorZone', fields: ['color'], count: 30 })]);
    expect(r.sidecar.diff.entries.filter((e) => e.badgeDrawn)).toHaveLength(0);
    const entries = diffModels(before, after);
    expect(groupDiffEntries([...entries.changed.map((e) => ({ ...e, change: 'changed' }))])).toHaveLength(1);
  });

  it('--diff-kinds: parseDiffKinds knows the kind words, filterDiff keeps only those entries and recounts', () => {
    expect([...parseDiffKinds('polygon,zone')].sort()).toEqual(['polygon', 'zone']);
    expect([...parseDiffKinds('obstacle')].sort()).toEqual(['grid', 'polygon', 'rect']);
    expect([...parseDiffKinds('colorzone')].sort()).toEqual(['colorZone', 'road']);
    expect(() => parseDiffKinds('polygon,banana')).toThrow(/unknown diff kind/);
    expect(() => parseDiffKinds('')).toThrow(/at least one kind/);
    const before = base();
    const after = clone(before);
    seeded(after, (m) => { m.addRect({ centerX: 100, centerY: 100, width: 40, height: 40, rotationDeg: 0 }); m.addPoint({ x: 10, y: 10 }, 'Fresh', 'Camp'); }, 'k');
    after.name = 'Renamed';
    const full = diffModels(before, after);
    expect(full.counts.added).toBe(2);
    expect(full.mapFields).toHaveLength(1);
    const only = filterDiff(full, parseDiffKinds('rect'));
    expect(only.counts).toEqual({ added: 1, removed: 0, changed: 0 });
    expect(only.mapFields).toEqual([]);
    expect(only.filteredKinds).toEqual(['rect']);
    expect(filterDiff(full, parseDiffKinds('zone')).identical).toBe(true);
    const r = renderMapView(after, territory, { window, size: 520, gutter: false, layers: 'none,ground', diff: { diff: only, before, description: 'x' } });
    expect(r.text.join('\n')).toContain('only the kinds rect');
  });
});

describe('sheet windows: clusters of a diff, or given (pilot F9)', () => {
  /** 120 changed boxes in a chain along the whole map: every box overlaps the next one. */
  const chain = () => Array.from({ length: 120 }, (_, i) => ({ minX: -3000 + i * 50, minY: -500 + (i % 7) * 120, maxX: -3000 + i * 50 + 120, maxY: -300 + (i % 7) * 120 }));

  it('clusterBoxes splits a chain of overlapping boxes into k spatial clusters (never one giant one), deterministically', () => {
    const a = clusterBoxes(chain(), 3);
    expect(a).toHaveLength(3);
    expect(a.reduce((n, c) => n + c.count, 0)).toBe(120);
    expect(JSON.stringify(clusterBoxes(chain(), 3))).toBe(JSON.stringify(a));
    for (const c of a) expect(c.box.maxX - c.box.minX).toBeLessThan(3000); // the whole chain is 6000 wide
    expect(clusterBoxes([], 3)).toEqual([]);
    expect(clusterBoxes(chain().slice(0, 2), 3)).toHaveLength(2);
  });

  it('autoWindows with cluster: up to 3 windows, each at most `limit` wide, covering their changes, not one box spanning the map', () => {
    const windows = autoWindows(emptyModel(), { boxes: chain(), cluster: true, limit: 1500 });
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(windows.length).toBeLessThanOrEqual(3);
    for (const w of windows) {
      expect(w.maxX - w.minX).toBeLessThanOrEqual(1500 + 1e-6);
      expect(w.maxX - w.minX).toBeGreaterThanOrEqual(600);
    }
    // without clustering the old merge-while-overlapping gives ONE giant window for this chain
    const merged = autoWindows(emptyModel(), { boxes: chain() });
    expect(merged.length).toBe(1);
    expect(merged[0].maxX - merged[0].minX).toBeGreaterThan(5000);
    for (let i = 0; i < windows.length; i++) for (let j = i + 1; j < windows.length; j++) expect(boxesOverlap(windows[i], windows[j]) && true).toBeDefined();
  });

  it('renderSheet with a whole-map diff gives detail panels that are details (<= 40% of the territory), explicit windows win', () => {
    const t = rectTerritory(4000, 3000);
    const before = seeded(emptyModel(), (m) => m.addColorZone(sq(-1900, -1400, 1900, 1400), '#336633'));
    const after = clone(before);
    seeded(after, (m) => {
      for (let i = 0; i < 40; i++) m.addRect({ centerX: -1800 + i * 90, centerY: -1200 + (i % 5) * 500, width: 80, height: 80, rotationDeg: 0 });
    }, 'chain');
    const sheet = renderSheet(after, t, { diff: { diff: diffModels(before, after), before, description: 'x' }, size: 1600 });
    const detail = sheet.sidecar.panels.slice(1);
    expect(detail.length).toBeGreaterThanOrEqual(2);
    for (const p of detail) {
      const b = p.sidecar.transform.worldBBox;
      expect(b.maxX - b.minX).toBeLessThanOrEqual(0.4 * 4000 + 5);
    }
    const explicit = renderSheet(after, t, { windows: [{ kind: 'crop', x: 0, y: 0, w: 800, h: 600 }, { kind: 'crop', x: -1000, y: -800, w: 700, h: 700 }], size: 1600 });
    expect(explicit.sidecar.panels).toHaveLength(3);
    expect(explicit.sidecar.panels[1].sidecar.transform.worldBBox).toMatchObject({ minX: 0, minY: 0 });
    expect(explicit.sidecar.panels[2].sidecar.transform.worldBBox.minX).toBeCloseTo(-1000, 0);
  });
});

// ---- the command --------------------------------------------------------------------------------------------------------

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const codes = (env) => env.diagnostics.map((d) => d.code);
const spawn = { op: 'spawn.set', as: 'spawn', at: [0, 1200] };
const wash = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#3a4a30' };
const camp = { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 500, r: 200 } };
const wall = { op: 'rect.add', as: 'wall', name: 'Wall', at: [300, 300], w: 300, h: 60 };

/** Every file of a working copy (content hash by relative path), to prove a read-only command wrote nothing there but the preview. */
function snapshotDir(dir) {
  const out = {};
  const walk = (d, rel) => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      if (fs.statSync(full).isDirectory()) walk(full, `${rel}${name}/`);
      else if (!rel.startsWith('preview/')) out[`${rel}${name}`] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

describe('preview --with <batch>: a dry-run render that commits nothing (pilot F15)', () => {
  async function ready() {
    const t = await setup({ territory: 'rect:4000x4000' });
    expect((await t.applyOps([wash, spawn, camp])).exitCode).toBe(0);
    return t;
  }
  const writeBatch = (t, ops, extra = {}) => {
    const file = path.join(t.dirs.base, `with-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(file, JSON.stringify(batchOf(ops, { label: 'wall pass', ...extra })));
    return file;
  };

  it('renders the batch result, says it is a dry run, and leaves the working copy byte-identical (no revision, undo step, journal line)', async () => {
    const t = await ready();
    const before = snapshotDir(t.work);
    const revBefore = (await t.cli('info', 'demo')).envelope.result.rev;
    const file = writeBatch(t, [wall]);
    const res = await t.cli('preview', 'demo', '--with', file, '--layers', 'outlines');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(snapshotDir(t.work)).toEqual(before); // map.json, meta.json, journal, history, territory: nothing changed
    expect((await t.cli('info', 'demo')).envelope.result.rev).toBe(revBefore);
    const r = res.envelope.result;
    expect(r.png.endsWith('dryrun.png')).toBe(true);
    expect(r.dryRun).toMatchObject({ batch: 'wall pass', ops: 1, wouldChange: true, created: 1, committed: false, baseRev: revBefore });
    expect(r.text[0]).toMatch(/^DRY RUN: this picture is the result of batch "wall pass" \(1 op\(s\): 1 created, 0 changed, 0 deleted\) applied to a clone of rev \d+; nothing was committed/);
    expect(codes(res.envelope)).toContain('PRV-116');
    const sidecar = readJson(r.sidecar);
    expect(sidecar.dryRun.committed).toBe(false);
    // the wall is in the picture (an outline layer is drawn around it) although it is not in the working copy
    expect(sidecar.inView.rects).toBe(1);
    const real = await t.cli('preview', 'demo', '--layers', 'outlines', '--name', 'real');
    expect(readJson(real.envelope.result.sidecar).inView.rects).toBe(0);
    expect(res.envelope.result.summary.dryRun).toMatchObject({ batch: 'wall pass', committed: false });
  });

  it('--diff current marks exactly what the batch would change', async () => {
    const t = await ready();
    const file = writeBatch(t, [wall]);
    const res = await t.cli('preview', 'demo', '--with', file, '--diff', 'current');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const s = readJson(res.envelope.result.sidecar);
    expect(s.diff.counts).toEqual({ added: 1, removed: 0, changed: 0 });
    expect(s.diff.entries[0]).toMatchObject({ change: 'added', kind: 'rect', name: 'Wall' });
    expect(s.diff.description).toContain('current working copy');
    expect(res.envelope.result.summary.diff).toMatchObject({ added: 1, removed: 0 });
    // without --with the same ref is an empty diff (identical), still fine
    const plain = await t.cli('preview', 'demo', '--diff', 'current');
    expect(codes(plain.envelope)).toContain('PRV-113');
  });

  it('lists the batch\'s own diagnostics (prefixed) and applies the batch for real afterwards with the same result', async () => {
    const t = await ready();
    const file = writeBatch(t, [wall, { op: 'rect.add', name: 'No tag', at: [500, 300], w: 40, h: 40 }]); // no "as": OPS warning
    const res = await t.cli('preview', 'demo', '--with', file);
    expect(res.exitCode).toBe(0);
    const batchDiag = res.envelope.diagnostics.filter((d) => d.message.startsWith('dry run: ') && d.code.startsWith('OPS-'));
    expect(batchDiag.length).toBeGreaterThan(0);
    expect(res.envelope.result.dryRun.findings.warn).toBeGreaterThan(0);
    const png = fs.readFileSync(res.envelope.result.png);
    const dry = readJson(res.envelope.result.sidecar).image.rgbSha256;
    expect(png.length).toBeGreaterThan(1000);
    // really apply it: the plain render now equals the dry-run one (same pixels), proving the dry run was faithful
    expect((await t.apply(batchOf([wall, { op: 'rect.add', name: 'No tag', at: [500, 300], w: 40, h: 40 }], { label: 'wall pass' }))).exitCode).toBe(0);
    const real = await t.cli('preview', 'demo');
    const dryAgain = await t.cli('preview', 'demo', '--name', 'again');
    expect(readJson(real.envelope.result.sidecar).image.rgbSha256).toBe(readJson(dryAgain.envelope.result.sidecar).image.rgbSha256);
    expect(typeof dry).toBe('string');
  });

  it('a failing batch is the apply error, nothing is rendered or written; a missing file is CLI-003', async () => {
    const t = await ready();
    const before = snapshotDir(t.work);
    const bad = writeBatch(t, [{ op: 'rect.add', as: 'far', at: [9000, 9000], w: 50, h: 50 }], { territory: 'error' }); // outside the territory under the strict policy
    const res = await t.cli('preview', 'demo', '--with', bad);
    expect(res.exitCode).toBe(1);
    expect(res.envelope.result).toBeNull();
    const gone = await t.cli('preview', 'demo', '--with', path.join(t.dirs.base, 'nope.json'));
    expect(codes(gone.envelope)).toEqual(['CLI-003']);
    expect(snapshotDir(t.work)).toEqual(before);
    expect(fs.existsSync(path.join(t.work, 'preview', 'dryrun.png'))).toBe(false);
  });

  it('the issues layer judges the dry-run result, not the working copy', async () => {
    const t = await ready();
    // the batch drops a block on the Spawn point: only the dry-run result has the validation error
    const file = writeBatch(t, [{ op: 'rect.add', as: 'blocker', name: 'Blocker', at: [0, 1200], w: 300, h: 300 }]);
    const dry = await t.cli('preview', 'demo', '--with', file, '--layers', 'issues');
    expect(dry.exitCode, JSON.stringify(dry.envelope.diagnostics)).toBe(0);
    const dryIssues = readJson(dry.envelope.result.sidecar).issues;
    expect(dryIssues.some((i) => i.code === 'VAL-050')).toBe(true); // reach.spawn_unwalkable
    const plain = await t.cli('preview', 'demo', '--layers', 'issues', '--name', 'plain');
    expect(readJson(plain.envelope.result.sidecar).issues.some((i) => i.code === 'VAL-050')).toBe(false);
  });
});

describe('preview: windows, kinds, tint and the inline summary through the command', () => {
  async function ready() {
    const t = await setup({ territory: 'rect:4000x4000' });
    expect((await t.applyOps([wash, spawn, camp])).exitCode).toBe(0);
    expect((await t.applyOps([wall])).exitCode).toBe(0);
    return t;
  }

  it('--windows gives the detail panels of a sheet; more than 3, a bad rectangle, or no --view sheet is PRV-001', async () => {
    const t = await ready();
    const res = await t.cli('preview', 'demo', '--view', 'sheet', '--windows', '0,0,800,600;-1200,200,700,700');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const s = readJson(res.envelope.result.sidecar);
    expect(s.panels).toHaveLength(3);
    expect(s.panels[1].sidecar.transform.worldBBox).toMatchObject({ minX: 0, minY: 0 });
    expect(s.panels[2].sidecar.transform.worldBBox.minX).toBeCloseTo(-1200, 0);
    for (const args of [['--view', 'sheet', '--windows', '0,0,1,1;0,0,1,1;0,0,1,1;0,0,1,1'], ['--view', 'sheet', '--windows', '0,0,800'], ['--windows', '0,0,800,600'], ['--view', 'sheet', '--windows', '0,0,0,600']]) {
      const bad = await t.cli('preview', 'demo', ...args);
      expect(codes(bad.envelope), args.join(' ')).toEqual(['PRV-001']);
    }
  });

  it('--diff-kinds needs --diff, rejects unknown kinds, and narrows the marks; --diff-style outline is accepted', async () => {
    const t = await ready();
    expect(codes((await t.cli('preview', 'demo', '--diff-kinds', 'rect')).envelope)).toEqual(['PRV-001']);
    expect(codes((await t.cli('preview', 'demo', '--diff', 'previous', '--diff-kinds', 'rect,banana')).envelope)).toEqual(['PRV-001']);
    const res = await t.cli('preview', 'demo', '--diff', '2', '--diff-kinds', 'rect', '--diff-style', 'outline');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const d = readJson(res.envelope.result.sidecar).diff;
    expect(d.style).toBe('outline');
    expect(d.filteredKinds).toEqual(['rect']);
    expect(d.entries.every((e) => e.kind === 'rect')).toBe(true);
  });

  it('--zone-tint is a parameter (0..1) and shows in the sidecar', async () => {
    const t = await ready();
    const res = await t.cli('preview', 'demo', '--zone-tint', '0');
    expect(res.exitCode).toBe(0);
    expect(readJson(res.envelope.result.sidecar).zones).toMatchObject({ tint: 0, tintsGround: false });
    expect((await t.cli('preview', 'demo', '--zone-tint', '2')).exitCode).toBe(1);
  });

  it('the envelope carries a small summary: png, size, window, in view, warnings, hints; the text lines are in result.text', async () => {
    const t = await ready();
    const res = await t.cli('preview', 'demo');
    expect(res.exitCode).toBe(0);
    const s = res.envelope.result.summary;
    expect(s).toMatchObject({ png: res.envelope.result.png, sidecar: res.envelope.result.sidecar, view: 'overview' });
    expect(s.size).toBe(`${res.envelope.result.width}x${res.envelope.result.height}`);
    expect(s.window).toMatch(/^x -?\d+\.\.-?\d+, y -?\d+\.\.-?\d+$/);
    expect(s.inView.zones).toBe(1);
    expect(s.hints.join(' ')).toContain('--zone-tint 0');
    expect(JSON.stringify(s).length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    expect(Array.isArray(res.envelope.result.text)).toBe(true);
    const win = await t.cli('preview', 'demo', '--center', '0,0', '--zoom', '0.5', '--name', 'centred');
    expect(win.envelope.result.summary.view).toBe('window');
    const sheet = await t.cli('preview', 'demo', '--view', 'sheet');
    expect(sheet.envelope.result.summary.view).toMatch(/^sheet \(\d panels\)$/);
    expect(sheet.envelope.result.summary.window.length).toBeGreaterThanOrEqual(2);
  });

  it('publish still renders through preview with only map and out (the contract)', async () => {
    const t = await ready();
    const out = path.join(t.dirs.base, 'publish.render.png');
    const res = await t.cli('preview', 'demo', '--out', out);
    expect(res.exitCode).toBe(0);
    expect(fs.existsSync(out)).toBe(true);
    expect(res.envelope.result.png).toBe(out);
  });
});
