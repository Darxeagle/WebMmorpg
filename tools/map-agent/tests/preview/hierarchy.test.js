// The hierarchy layer: every feature outlined with a dashed line, denser for deeper features, off by default.

import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { resolveLayers } from '../../lib/preview/presets.js';
import { emptyModel, seeded, rectTerritory, sq, pixelAt } from './helpers.js';

const base = { window: { kind: 'bbox', bbox: { minX: -250, minY: -250, maxX: 250, maxY: 250 } }, size: 520, gutter: false, layers: 'none,hierarchy' };
const render = (model, opts = {}) => renderMapView(model, rectTerritory(400), { ...base, ...opts });

/** A place with one building in it (a feature tree of depth 2) and a loose feature. */
const tree = () => seeded(emptyModel(), (m) => {
  const place = m.addColorZone(sq(-200, -200, 200, 200), '#6f8a45');
  const house = m.addColorZone(sq(-100, -100, 0, 0), '#8a6a48');
  const loose = m.addColorZone(sq(100, 100, 150, 150), '#8a6a48');
  m.groups.push({ id: 'g-place', name: 'place', memberIds: [place.id], genTag: 'place' });
  m.groups.push({ id: 'g-house', name: 'house', memberIds: [house.id], genTag: 'house', genParent: 'place' });
  m.groups.push({ id: 'g-loose', name: 'loose', memberIds: [loose.id], genTag: 'loose' });
});

const lit = (res) => {
  const corner = pixelAt(res, 2, 2);
  let n = 0;
  for (let y = 0; y < res.height; y += 1) for (let x = 0; x < res.width; x += 1) if (pixelAt(res, x, y).some((c, i) => c !== corner[i])) n++;
  return n;
};

describe('hierarchy layer', () => {
  it('is off by default and added by name', () => {
    expect(resolveLayers('overview', undefined).has('hierarchy')).toBe(false);
    expect(resolveLayers('overview', 'hierarchy').has('hierarchy')).toBe(true);
  });

  it('draws dashed outlines of every feature, and nothing for a map without features', () => {
    const res = render(tree());
    expect(res.sidecar.layers.find((l) => l.name === 'hierarchy').drawn).toBe(true);
    expect(lit(res)).toBeGreaterThan(300);
    expect(lit(render(seeded(emptyModel(), (m) => m.addColorZone(sq(-100, -100, 100, 100), '#6f8a45'))))).toBeLessThan(10);
  });
});
