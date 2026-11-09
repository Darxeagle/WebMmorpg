// Smoke / performance guard on the REAL hearthfield map (read-only; skipped when the file is absent).
// The legacy renderer needed 67 s and 560 MB for a map of this size; the new one must stay far below 2 s.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { renderSheet } from '../../lib/preview/sheet.js';
import { parseMapText } from '../../lib/doc/serialize.js';
import { Territory } from '../../lib/territory/Territory.js';

const REAL = path.resolve(import.meta.dirname, '..', '..', '..', '..', 'shared', 'maps', 'hearthfield', 'hearthfield.json');
const present = fs.existsSync(REAL);

describe.skipIf(!present)('the real hearthfield map', () => {
  const { model } = parseMapText(fs.readFileSync(REAL, 'utf8'), { source: 'hearthfield.json' });
  // the map's own published territory
  const territory = Territory.load(path.join(path.dirname(REAL), 'hearthfield.territory.json'));

  it('renders the overview in under 2 seconds, at about 1400 px, without throwing', () => {
    const t0 = performance.now();
    const res = renderMapView(model, territory, { view: 'overview' });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(2000);
    expect(Math.max(res.width, res.height)).toBeLessThanOrEqual(1400);
    expect(res.sidecar.inView.points).toBe(model.points.length);
    expect(res.sidecar.inView.colorZones).toBeLessThanOrEqual(model.colorZones.filter((z) => !z.road).length); // washes outside the territory are not in view
    expect(res.sidecar.markers.length).toBe(model.points.length + model.zones.length);
    expect(res.text.length).toBeGreaterThan(10);
  });

  it('every layer at once (navmesh, outlines, client look, grid, legend) stays under 2 seconds', () => {
    const t0 = performance.now();
    const res = renderMapView(model, territory, { view: 'overview', layers: 'all', obstacles: 'both', labels: 'numbers' });
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(res.sidecar.layers.filter((l) => l.drawn).length).toBeGreaterThan(10);
  });

  it('a detail window around Spawn and a contact sheet are fast too', () => {
    const t0 = performance.now();
    const detail = renderMapView(model, territory, { view: 'detail', window: { kind: 'around', refs: ['Spawn'] }, labels: 'names' });
    const sheet = renderSheet(model, territory, {});
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(detail.sidecar.transform.unitsPerPx).toBeLessThan(2);
    expect(sheet.width).toBeLessThanOrEqual(2000);
    expect(sheet.height).toBeLessThanOrEqual(2000);
  });

  it('does not modify the model it was given', () => {
    const before = JSON.stringify(model);
    renderMapView(model, territory, { layers: 'all' });
    expect(JSON.stringify(model)).toBe(before);
  });
});
