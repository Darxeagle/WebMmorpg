// The decor layer of the preview: footprint outlines coloured by what the prop does, a dot in the colour of the prop, an optional type label, the legend and
// sidecar facts, the diff of decor, and the barriers layer for passable obstacles. The registry is the fixture of helpers/decorRegistry.js.

import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { LAYER_NAMES, LAYER_ORDER, PRESETS, resolveLayers } from '../../lib/preview/presets.js';
import { DECOR_SOLID, DECOR_SHOT, DECOR_SOFT } from '../../lib/preview/palette.js';
import { diffModels } from '../../lib/preview/diff.js';
import { parseColor } from '../../lib/kernel/color.js';
import { emptyModel, seeded, rectTerritory, sq, worldPixel, near } from './helpers.js';
import { fixtureDecor, decorObject, decorJson, writeDecorRegistry } from '../helpers/decorRegistry.js';
import { buildOutputsCached } from '../../lib/compile/compileWorking.js';
import { travelField } from '../../lib/validation/field.js';
import { tempDir } from '../helpers/tmp.js';

const reg = fixtureDecor();
const territory = rectTerritory(800);
const render = (model, opts = {}) => renderMapView(model, territory, { decorRegistry: reg, size: 800, gutter: false, ...opts });

const GROUND = parseColor('#3a4a30');
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** A 1 px line is anti-aliased over two pixels: some pixel around the world point is closer to the line colour than to the ground. */
const onLine = (res, x, y, color) => [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => { const p = worldPixel(res, x + dx, y + dy); return dist(p, color) < dist(p, GROUND); }));

function mapWith(...objects) {
  return seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-400, -400, 400, 400), '#3a4a30');
    m.decor.push(...objects);
  });
}

describe('the decor layer is a layer of the design look', () => {
  it('is in the layer list between roads and territory, on by default (overview, detail, sheet), can be switched off', () => {
    expect(LAYER_NAMES).toContain('decor');
    expect(LAYER_ORDER.indexOf('decor')).toBe(LAYER_ORDER.indexOf('roads') + 1);
    expect(LAYER_ORDER.indexOf('hierarchy')).toBe(LAYER_ORDER.indexOf('decor') + 1);       // (the hierarchy layer is off by default and sits between decor and territory)
    expect(LAYER_ORDER.indexOf('territory')).toBe(LAYER_ORDER.indexOf('decor') + 2);
    for (const view of ['overview', 'detail', 'sheet']) expect(PRESETS[view]).toContain('decor');
    expect(resolveLayers('overview', 'no-decor').has('decor')).toBe(false);
    expect(resolveLayers('overview', 'none,decor')).toEqual(new Set(['decor']));
  });
});

describe('what it draws', () => {
  // a haystack (solid), a signpost (blocks walking, shots pass), a bush (walk-through), and a bush made solid, 160 apart on a 800 x 800 map at 1 px per unit
  const model = () => mapWith(
    decorObject('haystack', -240, 0),
    decorObject('signpost', -80, 0),
    decorObject('bush', 80, 0, { color: '#c03030' }),
    decorObject('bush', 240, 0, { passable: false, shootThrough: false }),
  );

  it('outlines the footprint of each prop in the colour of what it does: orange solid, yellow dashes, mint dashes', () => {
    const res = render(model(), { layers: 'none,ground,decor', labels: 'none' }); // (a label would sit on the outline of the big haystack)
    // the haystack footprint is a 12-gon around (-240, 0), rx 32: its right edge is the vertical line x = -208 (tangent point), y within +-8
    expect(onLine(res, -208, 0, DECOR_SOLID)).toBe(true);
    expect(onLine(res, -160, 0, DECOR_SOLID)).toBe(false); // nothing 48 units to the right of the outline
    // the made-solid bush has the same colour (rx 16: right edge at x = 256)
    expect(onLine(res, 256, 0, DECOR_SOLID)).toBe(true);
    // the dashed ones: some pixel along the right edge x = -80 + 6 carries the colour (dashes: look along the edge)
    const probe = (x, color) => [-3, -2, -1, 0, 1, 2, 3].some((dy) => onLine(res, x, dy, color));
    expect(probe(-74, DECOR_SHOT)).toBe(true); // the signpost: rx 6, the right edge at -80 + 6
    expect(probe(96, DECOR_SOFT)).toBe(true); // the bush: rx 16
  });

  it('draws a dot at the foot point in the colour of the prop (its own colour, else the base colour of its type)', () => {
    const res = render(model(), { layers: 'none,ground,decor' });
    expect(near(worldPixel(res, 80, 0), parseColor('#c03030'), 3)).toBe(true); // the bush with its own colour
    expect(near(worldPixel(res, -240, 0), parseColor('#c8a24a'), 3)).toBe(true); // the haystack: base colour of its type
  });

  it('writes the type next to the dot when there are few props in view (auto labels), always with --labels names, never with --labels none', () => {
    const lit = (res) => {
      // the label sits to the right of the dot in near-white: find any such pixel in the strip right of the haystack dot
      for (let dx = 6; dx < 60; dx++) for (let dy = -8; dy < 4; dy++) if (near(worldPixel(res, -240 + dx, dy), [235, 235, 220], 6)) return true;
      return false;
    };
    expect(lit(render(model(), { layers: 'none,ground,decor' }))).toBe(true);
    expect(lit(render(model(), { layers: 'none,ground,decor', labels: 'none' }))).toBe(false);
    const crowded = mapWith(...Array.from({ length: 30 }, (_, i) => decorObject('bush', -300 + (i % 10) * 60, -200 + Math.floor(i / 10) * 60)));
    expect(lit(render(crowded, { layers: 'none,ground,decor' }))).toBe(false); // 30 in view: no labels in auto
  });

  it('facts, legend rows and the text summary say what is there', () => {
    const res = render(model());
    expect(res.sidecar.decor).toEqual({ total: 4, solid: 2, shotsPass: 1, walkThrough: 1, unknownType: 0, inView: 4 });
    expect(res.sidecar.inView.decor).toBe(4);
    expect(res.sidecar.layers.find((l) => l.name === 'decor')).toMatchObject({ drawn: true, note: '4 of 4 decor object(s) in view' });
    const legend = res.sidecar.legend.map((r) => r.label);
    expect(legend).toEqual(expect.arrayContaining(['orange outline: decor that stops walking and shots', 'yellow dashes: decor that stops walking, shots pass', 'mint dashes: decor you can walk through']));
    const text = res.text.join('\n');
    expect(text).toMatch(/Decor: 4 object\(s\), 4 in view: 2 stop walking and shots \(orange\), 1 stop walking only \(yellow dashes\), 1 walk-through \(mint dashes\)/);
    expect(text).toMatch(/In view: .*, 4 decor\./);
  });

  it('a prop whose type the registry lacks is a red dot without a footprint and a legend row', () => {
    const res = render(mapWith(decorObject('oak', 0, 0), decorObject('bush', 100, 0)));
    expect(res.sidecar.decor).toMatchObject({ total: 2, unknownType: 1, walkThrough: 1 });
    expect(res.sidecar.legend.some((r) => /type is not in the registry/.test(r.label))).toBe(true);
  });

  it('a registry that cannot be read is PRV-117 and the props are drawn as dots only', () => {
    const res = renderMapView(mapWith(decorObject('bush', 0, 0)), territory, { decorRegistry: path.join(tempDir(), 'none.json'), size: 800, gutter: false });
    expect(res.diagnostics.map((d) => d.code)).toContain('PRV-117');
    expect(res.sidecar.decor).toMatchObject({ total: 1, unknownType: 1 });
  });

  it('a map without decor renders exactly as before: no decor key anywhere in the sidecar, no legend row, no text line', () => {
    const res = render(mapWith());
    expect('decor' in res.sidecar).toBe(false);
    expect('decor' in res.sidecar.inView).toBe(false);
    expect(res.sidecar.legend.some((r) => /decor/.test(r.label))).toBe(false);
    expect(res.text.join('\n')).not.toMatch(/Decor:/);
    expect(res.diagnostics.map((d) => d.code)).not.toContain('PRV-117');
  });

  it('is deterministic (same input, same pixels) and never changes the model', () => {
    const m = model();
    const before = JSON.stringify(m.toJSON());
    const a = render(m);
    const b = render(m);
    expect(a.sidecar.image.rgbSha256).toBe(b.sidecar.image.rgbSha256);
    expect(JSON.stringify(m.toJSON())).toBe(before);
  });

  it('the scale of a prop scales its footprint on the picture', () => {
    const big = render(mapWith(decorObject('hay_bales', 0, 0, { scale: 1.6 })), { layers: 'none,ground,decor', labels: 'none' });
    const small = render(mapWith(decorObject('hay_bales', 0, 0)), { layers: 'none,ground,decor', labels: 'none' });
    // half width 58 / 2 = 29 (scale 1) or 46.4 (scale 1.6): the right edge is orange at x = 29 / 46 on y = 0
    expect(onLine(small, 29, 0, DECOR_SOLID)).toBe(true);
    expect(onLine(small, 46, 0, DECOR_SOLID)).toBe(false);
    expect(onLine(big, 46, 0, DECOR_SOLID)).toBe(true);
  });
});

describe('the barriers layer for passable obstacles', () => {
  it('a passable obstacle is dotted and counted in the facts; the legend says so; maps without one have no passable key', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-400, -400, 400, 400), '#3a4a30');
      m.addRect({ centerX: 0, centerY: 0, width: 200, height: 40, rotationDeg: 0, passable: true });
    });
    const res = render(model, { layers: 'none,ground,obstacles,barriers,legend' });
    expect(res.sidecar.barriers).toEqual({ invisible: 0, shootThrough: 0, passable: 1 });
    expect(res.sidecar.legend.some((r) => /cyan dots: passable \(walk through/.test(r.label))).toBe(true);
    expect(res.text.join('\n')).toMatch(/1 passable \(dots; you can walk through them, shots are still stopped\)/);
    const plain = seeded(emptyModel(), (m) => m.addRect({ centerX: 0, centerY: 0, width: 200, height: 40, rotationDeg: 0, shootThrough: true }));
    expect(render(plain).sidecar.barriers).toEqual({ invisible: 0, shootThrough: 1 });
  });
});

describe('diff: decor added, removed, moved', () => {
  it('shows up as shapes of kind decor, with their positions as boxes; --diff-kinds decor narrows to them', () => {
    const before = mapWith(decorObject('bush', 0, 0, { id: 'd1' }), decorObject('bush', 50, 0, { id: 'd2' }));
    const after = mapWith(decorObject('bush', 0, 40, { id: 'd1' }), decorObject('haystack', 100, 100, { id: 'd3' }));
    const diff = diffModels(before, after);
    expect(diff.counts).toEqual({ added: 1, removed: 1, changed: 1 });
    expect(diff.added[0]).toMatchObject({ kind: 'decor', id: 'd3', bbox: { minX: 100, minY: 100, maxX: 100, maxY: 100 } });
    expect(diff.changed[0].fields).toEqual(['y']);
    const res = render(after, { diff: { diff, before, description: 'before' } });
    expect(res.sidecar.diff.entries.map((e) => [e.change, e.kind])).toEqual([['added', 'decor'], ['removed', 'decor'], ['changed', 'decor']]);
    expect(res.text.join('\n')).toMatch(/\+1 added decor/);
  });
});

describe('the navmesh follows the registry the command was given, not the default place', () => {
  // Two haystacks 150 apart. In the fixture registry a haystack is a 64 x 32 ellipse (two holes in the walkable area); in this scratch registry it is 600 wide, so the
  // two merge into ONE hole. The repo ships its own registry whose haystack differs from both: a preview that baked against it would show another navmesh than compile.
  const wideJson = () => {
    const json = decorJson();
    json.groups.find((g) => g.id === 'farm').types.find((t) => t.id === 'haystack').footprint = { shape: 'ellipse', rx: 300, ry: 150 };
    return json;
  };
  const wide = () => fixtureDecor(wideJson());
  const stacks = () => mapWith(decorObject('haystack', -75, 0), decorObject('haystack', 75, 0));
  const holes = (res) => res.sidecar.navmesh.holes;

  it('the navmesh layer bakes with the registry of the command (a registry object, or its file) and says the same as compile', () => {
    const scratch = wide();
    expect(holes(render(stacks(), { layers: 'none,ground,navmesh' }))).toBe(2);
    expect(holes(render(stacks(), { layers: 'none,ground,navmesh', decorRegistry: scratch }))).toBe(1);
    const file = writeDecorRegistry(tempDir(), wideJson());
    expect(holes(render(stacks(), { layers: 'none,ground,navmesh', decorRegistry: file }))).toBe(1);
    expect(buildOutputsCached(stacks(), territory.polygons, scratch).stats.walkable.holes).toBe(1);
  });

  it('a registry the command cannot read degrades the navmesh layer (PRV-115); it does not quietly fall back to the default one', () => {
    const res = render(stacks(), { layers: 'none,ground,navmesh', decorRegistry: path.join(tempDir(), 'none.json') });
    expect(res.sidecar.navmesh).toBeNull();
    expect(res.diagnostics.map((d) => d.code)).toContain('PRV-115');
  });

  it('travelField takes the registry too (the field of a map with a wide prop has no cell inside it)', () => {
    const scratch = wide();
    const solid = (field) => field.dist.filter((d) => d === -1).length; // -1: a cell that is not walkable
    const withWide = travelField(stacks(), territory, { x: -380, y: -380 }, { cell: 25, decorRegistry: scratch });
    const withFixture = travelField(stacks(), territory, { x: -380, y: -380 }, { cell: 25, decorRegistry: reg });
    expect(solid(withWide)).toBeGreaterThan(solid(withFixture));
  });
});
