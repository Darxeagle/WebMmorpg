import path from 'node:path';
import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { diffModels, diffEntries, loadSnapshot } from '../../lib/preview/diff.js';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { renderBeforeAfter } from '../../lib/preview/sheet.js';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { parseMapText, serializeMap } from '../../lib/doc/serialize.js';
import { DIFF_ADDED, DIFF_REMOVED, DIFF_CHANGED } from '../../lib/preview/palette.js';
import { tempDir } from '../helpers/tmp.js';
import { emptyModel, seeded, rectTerritory, sq, pixelAt, near } from './helpers.js';

const clone = (model) => parseMapText(serializeMap(model)).model;

function baseModel() {
  return seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-150, -150, 150, 150), '#336633');
    m.addRect({ centerX: -100, centerY: 0, width: 60, height: 60, rotationDeg: 0 });
    m.addPoint({ x: 0, y: 100 }, 'Spawn', 'Spawn');
    m.addZone(sq(50, -150, 150, -50), 'Camp A', 'Camp');
  });
}

describe('diffModels', () => {
  it('detects added, removed and changed shapes by id', () => {
    const before = baseModel();
    const after = clone(before);
    seeded(after, (m) => m.addZone(sq(-150, 100, -50, 150), 'New Camp', 'Camp'), 'other-seed');
    after.obstacleRects.length = 0; // removed
    after.points[0].x = 60; // moved
    after.colorZones[0].color = '#663333'; // recoloured
    const d = diffModels(before, after);
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 2 });
    expect(d.identical).toBe(false);
    expect(d.added[0]).toMatchObject({ kind: 'zone', name: 'New Camp', bbox: { minX: -150, minY: 100, maxX: -50, maxY: 150 } });
    expect(d.removed[0]).toMatchObject({ kind: 'rect', bbox: { minX: -130, minY: -30, maxX: -70, maxY: 30 } });
    const moved = d.changed.find((c) => c.kind === 'point');
    expect(moved.fields).toEqual(['x']);
    expect(moved.before).toEqual({ minX: 0, minY: 100, maxX: 0, maxY: 100 });
    expect(moved.after).toEqual({ minX: 60, minY: 100, maxX: 60, maxY: 100 });
    expect(moved.bbox).toEqual({ minX: 0, minY: 100, maxX: 60, maxY: 100 });
    expect(d.changed.find((c) => c.kind === 'colorZone').fields).toEqual(['color']);
  });

  it('identical models (or a pure clone) have no differences; key order does not matter', () => {
    const before = baseModel();
    expect(diffModels(before, clone(before)).identical).toBe(true);
    const reordered = clone(before);
    reordered.points[0] = { y: reordered.points[0].y, x: reordered.points[0].x, kind: 'Spawn', name: 'Spawn', id: reordered.points[0].id };
    expect(diffModels(before, reordered).identical).toBe(true);
  });

  it('ignores derived data (bakedObstacles): a compile between two states is not a change', () => {
    const before = baseModel();
    const after = clone(before);
    after.bakedObstacles = [{ id: 'x', name: '', points: sq(0, 0, 10, 10), holes: [], color: '#5a463a' }];
    expect(diffModels(before, after).identical).toBe(true);
    const compiled = clone(after);
    compiled.bakedObstacles = [{ id: 'y', name: '', points: sq(5, 5, 50, 50), holes: [], color: '#5a463a' }];
    expect(diffModels(after, compiled).identical).toBe(true);
  });

  it('a shape that only moved in the paint order is reported as changed with the field "order" (colorZones are painted in array order)', () => {
    const m = seeded(emptyModel(), (mm) => {
      mm.addColorZone(sq(0, 0, 50, 50), '#111111');
      mm.addColorZone(sq(10, 10, 60, 60), '#222222');
    });
    const re = clone(m);
    re.colorZones.reverse();
    const d = diffModels(m, re);
    expect(d.counts.added + d.counts.removed).toBe(0);
    expect(d.changed.length).toBeGreaterThan(0);
    expect(d.changed.every((c) => c.fields.includes('order'))).toBe(true);
    // removing an unrelated earlier shape does not make the later ones "changed"
    const dropped = clone(m);
    dropped.colorZones.shift();
    expect(diffModels(m, dropped).counts).toEqual({ added: 0, removed: 1, changed: 0 });
  });

  it('reports changed top-level fields (name, padding)', () => {
    const before = baseModel();
    const after = clone(before);
    after.name = 'Renamed';
    after.navMeshPadding = 12;
    const d = diffModels(before, after);
    expect(d.mapFields).toEqual([{ field: 'name', before: 'Prv Test', after: 'Renamed' }, { field: 'navMeshPadding', before: 10, after: 12 }]);
    expect(d.identical).toBe(false);
  });

  it('diffEntries numbers added, then removed, then changed', () => {
    const before = baseModel();
    const after = clone(before);
    seeded(after, (m) => m.addPoint({ x: 1, y: 1 }, 'New', 'Camp'), 's2');
    after.obstacleRects.length = 0;
    after.zones[0].name = 'Camp B';
    const e = diffEntries(diffModels(before, after));
    expect(e.map((x) => x.change)).toEqual(['added', 'removed', 'changed']);
  });
});

describe('the diff overlay on the picture', () => {
  const window = { kind: 'bbox', bbox: { minX: -250, minY: -250, maxX: 250, maxY: 250 } };
  const render = (after, before, opts = {}) => {
    const diff = diffModels(before, after);
    return renderMapView(after, rectTerritory(400), { window, size: 520, gutter: false, layers: 'none,ground', diff: { diff, before, description: 'rev 1: test' }, ...opts });
  };
  const hits = (res, wx0, wy0, wx1, wy1, colour, tol) => {
    const a = res.viewport.toPx({ x: wx0, y: wy0 });
    const b = res.viewport.toPx({ x: wx1, y: wy1 });
    let n = 0;
    for (let y = Math.ceil(a.y); y < Math.floor(b.y); y++) for (let x = Math.ceil(a.x); x < Math.floor(b.x); x++) if (near(pixelAt(res, x, y), colour, tol)) n++;
    return n;
  };

  it('marks added shapes green, removed ones red (drawn from the older state) and changed ones yellow with numbered plates', () => {
    const before = baseModel();
    const after = clone(before);
    seeded(after, (m) => m.addRect({ centerX: 100, centerY: 100, width: 40, height: 40, rotationDeg: 0 }), 'add');
    after.obstacleRects.splice(0, 1); // removes the rect at (-100,0)
    after.zones[0].name = 'Camp B';
    const res = render(after, before);
    expect(hits(res, 75, 75, 125, 125, DIFF_ADDED, 30)).toBeGreaterThan(20);
    expect(hits(res, -140, -40, -60, 40, DIFF_REMOVED, 30)).toBeGreaterThan(15);
    expect(hits(res, 40, -160, 160, -40, DIFF_CHANGED, 30)).toBeGreaterThan(15);
    const d = res.sidecar.diff;
    expect(d.description).toBe('rev 1: test');
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 1 });
    expect(d.entries.map((e) => [e.n, e.change, e.badgeDrawn])).toEqual([[1, 'added', true], [2, 'removed', true], [3, 'changed', true]]);
    expect(d.entries[2].fields).toEqual(['name']);
    const text = res.text.join('\n');
    expect(text).toContain('Diff vs rev 1: test: 1 added');
    expect(text).toContain('+1 added rect');
    expect(text).toContain('-2 removed rect');
    expect(text).toContain('~3 changed zone');
    expect(res.sidecar.legend.map((l) => l.label).join('|')).toContain('added since the compared state');
  });

  it('a diff with no differences still renders and says so in the counts', () => {
    const before = baseModel();
    const res = render(clone(before), before);
    expect(res.sidecar.diff.counts).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(res.sidecar.diff.entries).toEqual([]);
  });

  it('is part of the deterministic picture: no diff -> no overlay pixels', () => {
    const before = baseModel();
    const after = clone(before);
    after.points[0].x = 90;
    const plain = renderMapView(after, rectTerritory(400), { window, size: 520, gutter: false, layers: 'none,ground' });
    const marked = render(after, before);
    expect(plain.sidecar.image.rgbSha256).not.toBe(marked.sidecar.image.rgbSha256);
    expect(plain.sidecar.diff).toBeNull();
  });

  it('side by side: before | after of the same window (same transform), only the after panel is marked', () => {
    const before = baseModel();
    const after = clone(before);
    seeded(after, (m) => m.addPoint({ x: 100, y: 100 }, 'Fresh', 'Camp'), 'add2');
    const sheet = renderBeforeAfter(after, rectTerritory(400), { model: before, diff: diffModels(before, after), description: 'rev 1: test' }, { window, layers: 'none,ground,points' });
    expect(sheet.sidecar.kind).toBe('sheet');
    expect(sheet.sidecar.panels).toHaveLength(2);
    const [a, b] = sheet.sidecar.panels;
    expect(a.caption).toContain('BEFORE');
    expect(b.caption).toContain('AFTER');
    expect(a.sidecar.transform.scale).toBe(b.sidecar.transform.scale);
    expect(a.sidecar.transform.worldBBox).toEqual(b.sidecar.transform.worldBBox);
    expect(a.sidecar.diff).toBeNull();
    expect(b.sidecar.diff.counts.added).toBe(1);
    expect(sheet.width).toBeLessThanOrEqual(2000);
    expect(sheet.height).toBeLessThanOrEqual(2000);
    expect(a.sidecar.markers.some((m) => m.name === 'Fresh')).toBe(false);
    expect(b.sidecar.markers.some((m) => m.name === 'Fresh')).toBe(true);
  });
});

describe('loadSnapshot (an older state of a working copy)', () => {
  function workingCopy() {
    const dir = path.join(tempDir(), 'demo');
    const model = emptyModel({ mapId: 'demo', name: 'Demo' });
    const doc = MapDocument.create(dir, { model, now: () => new Date('2026-01-01T00:00:00Z') });
    doc.model.addPoint({ x: 1, y: 1 }, 'One', 'Camp');
    doc.commit('add one'); // rev 2
    doc.model.addPoint({ x: 2, y: 2 }, 'Two', 'Camp');
    doc.commit('add two'); // rev 3
    return doc;
  }
  const names = (snapshot) => snapshot.model.points.map((p) => p.name);

  it('resolves a revision number, a hash prefix and "previous"', () => {
    const doc = workingCopy();
    expect(names(loadSnapshot(doc, '1'))).toEqual([]);
    expect(names(loadSnapshot(doc, '2'))).toEqual(['One']);
    expect(names(loadSnapshot(doc, '3'))).toEqual(['One', 'Two']);
    const prev = loadSnapshot(doc, 'previous');
    expect(names(prev)).toEqual(['One']);
    expect(prev.description).toContain('previous state');
    const hash = doc.meta.timeline[1].hash;
    const byHash = loadSnapshot(doc, hash.slice(0, 8));
    expect(names(byHash)).toEqual(['One']);
    expect(byHash.hash).toBe(hash);
    expect(loadSnapshot(doc, hash.toUpperCase().slice(0, 10)).hash).toBe(hash);
    expect(loadSnapshot(doc, '2').description).toBe('rev 2: add one');
  });

  it('also resolves revisions created by undo, and diffs against the current state', () => {
    const doc = workingCopy();
    doc.undo(); // rev 4 = the state of rev 2
    const snap = loadSnapshot(doc, '3');
    expect(names(snap)).toEqual(['One', 'Two']);
    const d = diffModels(snap.model, doc.model);
    expect(d.counts).toEqual({ added: 0, removed: 1, changed: 0 });
  });

  it('"published" uses meta.published.sha256 (history snapshot, else the shared file)', () => {
    const doc = workingCopy();
    expect(() => loadSnapshot(doc, 'published')).toThrow(expect.objectContaining({ code: 'PRV-004' }));
    doc.setMeta({ published: { sha256: doc.meta.timeline[1].hash, rev: 2, at: '2026-01-01T00:00:00Z' } });
    const snap = loadSnapshot(doc, 'published');
    expect(names(snap)).toEqual(['One']);
    expect(snap.description).toContain('last published');
    // snapshot trimmed from history: the shared file stands in
    fs.rmSync(path.join(doc.paths.history, `${doc.meta.timeline[1].hash}.json.gz`));
    const shared = path.join(tempDir(), 'demo.json');
    fs.writeFileSync(shared, JSON.stringify({ mapId: 'demo', name: 'Demo', points: [{ id: 'p', name: 'FromShared', kind: 'Camp', x: 0, y: 0 }] }));
    expect(names(loadSnapshot(doc, 'published', { sharedMapFile: shared }))).toEqual(['FromShared']);
    expect(() => loadSnapshot(doc, 'published')).toThrow(expect.objectContaining({ code: 'PRV-004' }));
  });

  it('refuses what it cannot resolve with PRV-004 and a hint', () => {
    const doc = workingCopy();
    for (const bad of ['99', '', 'zzz', 'deadbeef00', 'abc', '2x']) {
      let err;
      try {
        loadSnapshot(doc, bad);
      } catch (e) {
        err = e;
      }
      expect(err, `"${bad}"`).toMatchObject({ code: 'PRV-004' });
      expect(err.hint, `"${bad}"`).toBeTruthy();
    }
    const first = MapDocument.load(doc.dir);
    first.undo(2);
    expect(() => loadSnapshot(first, 'previous')).toThrow(expect.objectContaining({ code: 'PRV-004' })); // cursor at the start
  });

  it('an ambiguous prefix and a trimmed or corrupt snapshot are PRV-004 too', () => {
    const doc = workingCopy();
    const h = doc.meta.timeline[2].hash;
    fs.writeFileSync(path.join(doc.paths.history, `${h}.json.gz`), '{ not gzip');
    expect(() => loadSnapshot(doc, '3')).toThrow(/unreadable/);
    fs.rmSync(path.join(doc.paths.history, `${h}.json.gz`));
    expect(() => loadSnapshot(doc, '3')).toThrow(/no longer in history/);
    // two snapshots sharing a prefix
    fs.writeFileSync(path.join(doc.paths.history, 'aaaaaa11.json'), '{}');
    fs.writeFileSync(path.join(doc.paths.history, 'aaaaaa22.json'), '{}');
    expect(() => loadSnapshot(doc, 'aaaaaa')).toThrow(/2 snapshots start with that hash/);
  });
});
