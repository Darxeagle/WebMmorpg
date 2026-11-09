// The schematic parchment look of the preview: the layers `look` and `lookdiff`, the presets that swap the raw obstacles for them, the sidecar block `look`, the Hole cut
// (the client's rule: a hole cuts the masses taller than its floor), the drawn-versus-collision mismatch, the flag `--look`, and `--look parchment` with the Godot run
// stubbed (and once for real where Godot is installed). The draw tests assert on the sidecar, on stable pixel probes and on the RGB hash, never on exact pixels of an edge.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { LAYER_NAMES, LAYER_ORDER, LAYER_HELP, PRESETS, resolveLayers, LOOK_MODES } from '../../lib/preview/presets.js';
import { buildLookModel, drawOrder } from '../../lib/doc/lookModel.js';
import { LOOK_MASS_TOLERANCE } from '../../lib/kernel/limits.js';
import { iterShapes } from '../../lib/doc/shapes.js';
import { PRV_CODES } from '../../lib/preview/codes.js';
import { bakeDeps, findGodot, GODOT_DEFAULT_EXE } from '../../lib/bake/godot.js';
import { totalArea } from '../../lib/geom/poly.js';
import { parseColor } from '../../lib/kernel/color.js';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { makeCli } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';
import { fillDemo, workDir } from '../helpers/fixtures.js';
import { installFakeGodot, argOf, okRun, failedRun, timedOutRun, unstartableRun } from '../helpers/fakeGodot.js';
import { emptyModel, seeded, rectTerritory, sq, worldPixel, near } from './helpers.js';

const territory = rectTerritory(800);
const GROUND = '#d8c9a0';
const FLAGS = { passable: true, shootThrough: true }; // drawn-only

/** A look map: a wash over the territory and whatever `fill` adds. */
function lookMap(fill, { look = 'parchment' } = {}) {
  return seeded(emptyModel(), (m) => {
    if (look) m.look = look;
    m.addColorZone(sq(-400, -400, 400, 400), GROUND);
    fill(m);
  });
}
const polygon = (m, ring, props) => Object.assign(m.addPolygon(ring), props);
const model = (m) => buildLookModel(iterShapes(m));
const render = (m, opts = {}) => renderMapView(m, territory, { size: 800, gutter: false, ...opts });
const codes = (res) => res.diagnostics.map((d) => d.code);

describe('the look layers are layers of the design look', () => {
  it('are in the layer list after forest and before barriers, described, and off in the plain default sets', () => {
    expect(LAYER_NAMES).toEqual(expect.arrayContaining(['look', 'lookdiff']));
    expect(LAYER_ORDER.indexOf('look')).toBe(LAYER_ORDER.indexOf('forest') + 1);
    expect(LAYER_ORDER.indexOf('lookdiff')).toBe(LAYER_ORDER.indexOf('look') + 1);
    expect(LAYER_ORDER.indexOf('barriers')).toBe(LAYER_ORDER.indexOf('lookdiff') + 1);
    for (const name of ['look', 'lookdiff']) expect(LAYER_HELP[name], name).toBeTruthy();
    for (const view of ['overview', 'detail', 'sheet']) {
      expect(PRESETS[view]).not.toContain('look');
      expect(PRESETS[view]).not.toContain('lookdiff');
    }
  });

  it('a map with a look shows `look` instead of the raw `obstacles` by default; the others are as before', () => {
    for (const view of ['overview', 'detail', 'sheet']) {
      const plain = resolveLayers(view, undefined, { look: false });
      const withLook = resolveLayers(view, undefined, { look: true });
      expect(plain.has('obstacles'), view).toBe(true);
      expect(plain.has('look'), view).toBe(false);
      expect(withLook.has('look'), view).toBe(true);
      expect(withLook.has('obstacles'), view).toBe(false);
      expect(withLook.has('barriers'), view).toBe(true); // invisible collision stays visible
      expect([...withLook].filter((l) => l !== 'look').sort()).toEqual([...plain].filter((l) => l !== 'obstacles').sort());
    }
  });

  it('--obstacles client (and both) keep the saved bake: the obstacles layer stays and no look layer is added; --layers edits still win', () => {
    expect(resolveLayers('overview', undefined, { look: true, obstacles: 'client' }).has('look')).toBe(false);
    expect(resolveLayers('overview', undefined, { look: true, obstacles: 'client' }).has('obstacles')).toBe(true);
    expect(resolveLayers('overview', undefined, { look: true, obstacles: 'both' }).has('obstacles')).toBe(true);
    expect(resolveLayers('overview', 'obstacles', { look: true }).has('obstacles')).toBe(true);
    expect(resolveLayers('overview', 'no-look', { look: true }).has('look')).toBe(false);
    expect(resolveLayers('overview', 'lookdiff', { look: true }).has('lookdiff')).toBe(true);
    expect(resolveLayers('overview', 'none,look')).toEqual(new Set(['look']));
  });

  it('the look modes are auto | schematic | parchment, and the look layer is wanted for every map (the client has one look: a map without a `look` is parchment)', () => {
    expect(LOOK_MODES).toEqual(['auto', 'schematic', 'parchment']);
  });

  it('renderMapView picks the look layers for every map, with or without a `look`', () => {
    const m = lookMap((x) => polygon(x, sq(-100, -100, 100, 100), { kind: 'Building', color: '#b4846a' }));
    const layers = (res) => res.sidecar.layers.filter((l) => l.drawn).map((l) => l.name);
    expect(layers(render(m))).toContain('look');
    expect(layers(render(m))).not.toContain('obstacles');
    expect(layers(render(m, { look: 'auto' }))).toContain('look');
    const plain = lookMap((x) => polygon(x, sq(-100, -100, 100, 100), { kind: 'Building' }), { look: '' });
    expect(layers(render(plain))).toContain('look');
    expect(layers(render(plain))).not.toContain('obstacles');
    expect(layers(render(plain, { look: 'schematic' }))).toContain('look');
  });
});

describe('the model: masses, floors, holes, collision', () => {
  it('sorts the obstacles into drawn masses (with their height), floors and holes; vegetation and invisible ones are no masses', () => {
    const m = lookMap((x) => {
      polygon(x, sq(-300, -300, -200, -200), { kind: 'Building', heightCm: 700 });
      polygon(x, sq(-100, -300, 0, -200), { kind: 'Wall' }); // default 350
      polygon(x, sq(100, -300, 200, -200), { kind: 'Fence' }); // default 120
      polygon(x, sq(-300, -100, -200, 0), { kind: 'Rock' }); // 400
      polygon(x, sq(-100, -100, 0, 0), { kind: 'Cliff' }); // 600
      polygon(x, sq(100, -100, 200, 0), { kind: 'Room' }); // a floor
      polygon(x, sq(-300, 100, -200, 200), { kind: 'Forest', color: '#2b4725' }); // vegetation
      polygon(x, sq(-100, 100, 0, 200), { kind: 'Wall', invisible: true }); // collision only
      polygon(x, sq(100, 100, 200, 200), { kind: 'Hole', depthCm: -50, ...FLAGS });
    });
    const lm = model(m);
    expect(lm.masses.map((e) => [e.kind, e.level])).toEqual([['Building', 700], ['Wall', 350], ['Fence', 120], ['Rock', 400], ['Cliff', 600]]);
    expect(lm.floors.map((e) => e.kind)).toEqual(['Room']);
    expect(lm.holes.map((e) => [e.kind, e.level])).toEqual([['Hole', -50]]);
    expect(lm.facts).toMatchObject({ masses: 5, floors: 1, holes: 1, heights: { min: 120, max: 700 }, drawnOnly: 0, collisionOnly: 1 });
  });

  it('counts the drawn-only masses (passable + shootThrough; a thicket is no mass)', () => {
    const m = lookMap((x) => {
      polygon(x, sq(-300, -300, -200, -200), { kind: 'Building', ...FLAGS });
      polygon(x, sq(-100, -300, 0, -200), { kind: 'Building' });
      polygon(x, sq(100, -300, 200, -200), { kind: 'Bushes', color: '#4b6b35', ...FLAGS }); // a thicket is no mass
    });
    expect(model(m).facts).toMatchObject({ masses: 2, drawnOnly: 1 });
  });

  it('draws low masses first, taller ones on top; a hole floor comes after the masses of its level', () => {
    const m = lookMap((x) => {
      polygon(x, sq(-300, -300, -200, -200), { kind: 'Building', heightCm: 900, name: 'tall' });
      polygon(x, sq(-100, -300, 0, -200), { kind: 'Fence', name: 'low' });
      polygon(x, sq(100, -300, 200, -200), { kind: 'Hole', depthCm: 120, name: 'floor 120', ...FLAGS });
      polygon(x, sq(-300, 100, -200, 200), { kind: 'Rock', heightCm: 120, name: 'rock 120' });
      polygon(x, sq(100, 100, 200, 200), { kind: 'Hole', depthCm: -100, name: 'pit', ...FLAGS });
    });
    expect(drawOrder(model(m)).map((e) => e.name)).toEqual(['pit', 'low', 'rock 120', 'floor 120', 'tall']);
  });
});

describe('Hole cut logic (the client\'s rule: a hole cuts every mass taller than its floor level)', () => {
  const area = (ring) => totalArea([{ points: ring, holes: [] }]);
  const cutArea = (e) => totalArea(e.cut);
  const house = sq(-200, -200, 200, 200); // 400 x 400 = 160 000
  const door = sq(-50, 100, 50, 300); // 100 x 200, only the part inside the house cuts: 100 x 100

  it('cuts a mass taller than the hole floor out of it, to the hole\'s edge', () => {
    const lm = model(lookMap((x) => {
      polygon(x, house, { kind: 'Building', heightCm: 500 });
      polygon(x, door, { kind: 'Hole', depthCm: 0, ...FLAGS });
    }));
    expect(lm.masses[0].cut).toHaveLength(1);
    expect(Math.round(cutArea(lm.masses[0]))).toBe(Math.round(area(house) - 100 * 100));
  });

  it('a hole inside the mass leaves a ring: one region with one hole', () => {
    const lm = model(lookMap((x) => {
      polygon(x, house, { kind: 'Building' });
      polygon(x, sq(-50, -50, 50, 50), { kind: 'Hole', depthCm: -40, ...FLAGS });
    }));
    expect(lm.masses[0].cut).toHaveLength(1);
    expect(lm.masses[0].cut[0].holes).toHaveLength(1);
    expect(Math.round(cutArea(lm.masses[0]))).toBe(160000 - 10000);
  });

  it('does not cut a mass that is not taller than the floor (height <= depth), nor a floor, nor another hole', () => {
    const lm = model(lookMap((x) => {
      polygon(x, house, { kind: 'Fence', heightCm: 100 });
      polygon(x, sq(-150, -150, 150, 150), { kind: 'Hole', depthCm: 100, ...FLAGS }); // a raised floor as high as the fence: not cut
      polygon(x, sq(-50, -50, 50, 50), { kind: 'Room' });
    }));
    expect(Math.round(cutArea(lm.masses[0]))).toBe(160000);
    expect(lm.floors).toHaveLength(1);
    // one unit lower than the fence the same hole cuts it
    const cut = model(lookMap((x) => {
      polygon(x, house, { kind: 'Fence', heightCm: 100 });
      polygon(x, sq(-150, -150, 150, 150), { kind: 'Hole', depthCm: 99, ...FLAGS });
    }));
    expect(Math.round(cutArea(cut.masses[0]))).toBe(160000 - 300 * 300);
  });

  it('a hole cuts the tall masses and spares the low ones under the same footprint', () => {
    const lm = model(lookMap((x) => {
      polygon(x, house, { kind: 'Building', heightCm: 500, name: 'roof' });
      polygon(x, house, { kind: 'Fence', heightCm: 50, name: 'rug' });
      polygon(x, sq(-100, -100, 100, 100), { kind: 'Hole', depthCm: 50, ...FLAGS });
    }));
    const by = Object.fromEntries(lm.masses.map((e) => [e.name, e]));
    expect(Math.round(cutArea(by.roof))).toBe(160000 - 200 * 200);
    expect(Math.round(cutArea(by.rug))).toBe(160000); // 50 is not taller than the floor at 50
  });

  it('a mass wholly inside a hole is cut away entirely', () => {
    const lm = model(lookMap((x) => {
      polygon(x, sq(-50, -50, 50, 50), { kind: 'Building' });
      polygon(x, sq(-100, -100, 100, 100), { kind: 'Hole', depthCm: 0, ...FLAGS });
    }));
    expect(lm.masses[0].cut).toEqual([]);
  });

  it('the picture shows the cut: the hole shows its floor colour, the mass its own colour, the opening the ground', () => {
    const m = lookMap((x) => {
      polygon(x, house, { kind: 'Building', color: '#b4846a', heightCm: 500 });
      polygon(x, sq(-100, -100, 0, 0), { kind: 'Hole', depthCm: -40, color: '#2060c0', ...FLAGS }); // a pit with a blue floor
      polygon(x, sq(60, -100, 160, 0), { kind: 'Hole', depthCm: 0, ...FLAGS }); // an opening to the ground (no colour, ground level)
    });
    const res = render(m, { layers: 'none,ground,look', labels: 'none' });
    expect(near(worldPixel(res, 150, 150), parseColor('#b4846a'), 3)).toBe(true); // the roof, far from the shadows of the holes
    // the pit floor: the colour (the roof's shadow darkens its top-left strip, so probe the bottom right of it)
    expect(near(worldPixel(res, -15, -15), parseColor('#2060c0'), 3)).toBe(true);
    expect(near(worldPixel(res, 150, -15), parseColor(GROUND), 3)).toBe(true); // the opening shows the ground
  });
});

describe('what the look layer draws', () => {
  const one = (extra = {}) => lookMap((x) => polygon(x, sq(-100, -100, 100, 100), { kind: 'Building', color: '#b4846a', heightCm: 400, ...extra }));

  it('fills a mass with its authored colour (the client tone of its kind when none) and drops a shadow to the south-east, none to the north-west', () => {
    const res = render(one(), { layers: 'none,ground,look', labels: 'none' });
    expect(near(worldPixel(res, 0, 0), parseColor('#b4846a'), 2)).toBe(true);
    // 400 cm = 20 world units of shadow to the +x +y side: darker than the ground just right of and below the mass, plain ground left of and above it
    const lum = (p) => p[0] + p[1] + p[2];
    const ground = lum(parseColor(GROUND));
    expect(lum(worldPixel(res, 110, 0))).toBeLessThan(ground - 40);
    expect(lum(worldPixel(res, 0, 110))).toBeLessThan(ground - 40);
    expect(lum(worldPixel(res, 110, 110))).toBeLessThan(ground - 40);
    expect(near(worldPixel(res, -110, 0), parseColor(GROUND), 2)).toBe(true);
    expect(near(worldPixel(res, 0, -110), parseColor(GROUND), 2)).toBe(true);
    expect(near(worldPixel(res, 140, 0), parseColor(GROUND), 2)).toBe(true); // beyond the 20 units of shadow
    const noColour = render(lookMap((x) => polygon(x, sq(-100, -100, 100, 100), { kind: 'Wall' })), { layers: 'none,ground,look', labels: 'none' });
    expect(near(worldPixel(noColour, 0, 0), parseColor('#5c4125'), 2)).toBe(true); // the client's wall tone
  });

  it('a taller mass covers a lower one where they overlap, whatever their order in the map', () => {
    const a = lookMap((x) => {
      polygon(x, sq(-100, -100, 100, 100), { kind: 'Building', color: '#ff0000', heightCm: 900 });
      polygon(x, sq(0, 0, 200, 200), { kind: 'Building', color: '#0000ff', heightCm: 300 });
    });
    const res = render(a, { layers: 'none,ground,look', labels: 'none' });
    expect(near(worldPixel(res, 50, 50), parseColor('#ff0000'), 2)).toBe(true); // overlap: the 900 one on top
    expect(near(worldPixel(res, 150, 150), parseColor('#0000ff'), 2)).toBe(true);
  });

  it('writes h<height> on a mass and d<depth> on a hole when few objects are in view, and nothing with --labels none', () => {
    const m = lookMap((x) => {
      polygon(x, sq(-300, -100, -100, 100), { kind: 'Building', color: '#b4846a', heightCm: 450 });
      polygon(x, sq(100, -100, 300, 100), { kind: 'Hole', depthCm: -100, color: '#c9b98f', ...FLAGS });
    });
    const on = render(m, { layers: 'none,ground,look' });
    expect(on.sidecar.look.labels).toEqual({ drawn: 2, dropped: 0 });
    expect(render(m, { layers: 'none,ground,look', labels: 'none' }).sidecar.look.labels).toBe('none');
    expect(render(m, { layers: 'none,ground,look', labels: 'numbers' }).sidecar.look.labels).toBe('none');
    // the labels are pixels: the picture differs from the unlabelled one
    expect(on.sidecar.image.rgbSha256).not.toBe(render(m, { layers: 'none,ground,look', labels: 'none' }).sidecar.image.rgbSha256);
  });

  it('labels only a few objects: auto writes none above 16 in view, --labels names writes them', () => {
    const m = lookMap((x) => {
      for (let i = 0; i < 20; i++) polygon(x, sq(-380 + (i % 10) * 76, -200 + Math.floor(i / 10) * 150, -330 + (i % 10) * 76, -140 + Math.floor(i / 10) * 150), { kind: 'Building', color: '#b4846a', heightCm: 300 });
    });
    expect(render(m, { layers: 'none,ground,look', labels: 'auto' }).sidecar.look.labels).toBe('none');
    const names = render(m, { layers: 'none,ground,look', labels: 'names' }).sidecar.look.labels;
    expect(names.drawn + names.dropped).toBe(20);
  });

  it('an invisible obstacle is not drawn; a drawn-only one is (and the barriers layer does not outline it in the look)', () => {
    const m = lookMap((x) => {
      polygon(x, sq(-300, -100, -100, 100), { kind: 'Wall', color: '#ff0000', invisible: true });
      polygon(x, sq(100, -100, 300, 100), { kind: 'Building', color: '#00ff00', ...FLAGS });
    });
    const res = render(m, { layers: 'none,ground,look,barriers', labels: 'none' });
    expect(near(worldPixel(res, -200, 0), parseColor(GROUND), 2)).toBe(true); // an invisible wall is not filled (the barriers layer outlines its edge only)
    expect(near(worldPixel(res, 200, 0), parseColor('#00ff00'), 2)).toBe(true);
    expect(res.sidecar.barriers).toEqual({ invisible: 1, shootThrough: 0 }); // the drawn-only roof is no barrier
  });

  it('lists the look in the sidecar and the text summary, with a legend row per kind of mass', () => {
    const res = render(one(), {});
    expect(res.sidecar.look).toMatchObject({ mapLook: 'parchment', masses: 1, holes: 0, heights: { min: 400, max: 400 }, drawnOnly: 0, collisionOnly: 0, mismatchArea: 0, inView: { masses: 1, holes: 0 } });
    expect(res.sidecar.legend.map((l) => l.label)).toEqual(expect.arrayContaining([expect.stringContaining('look: building mass')]));
    expect(res.text.some((l) => l.startsWith('Look "parchment": 1 drawn mass(es) (heights 400..400 cm; 0 drawn-only), 0 hole(s)'))).toBe(true);
    expect(res.sidecar.layers.find((l) => l.name === 'look')).toMatchObject({ drawn: true, note: expect.stringContaining('1 mass(es)') });
  });

  it('a map without a look has the `look` block too (its look layer is drawn: it is parchment), and none when the look layer is taken away', () => {
    const plain = lookMap((x) => polygon(x, sq(-100, -100, 100, 100), { kind: 'Building' }), { look: '' });
    expect(render(plain).sidecar.look).toMatchObject({ mapLook: '', masses: 1 });
    expect(render(plain, { look: 'schematic' }).sidecar.look).toMatchObject({ mapLook: '', masses: 1 });
    expect(render(plain, { layers: 'no-look' }).sidecar.look).toBeUndefined();
    expect(render(plain, { layers: 'lookdiff' }).sidecar.look).toBeDefined();
  });

  it('is deterministic: the same map gives the same RGB hash, and the look layer changes the picture', () => {
    const m = lookMap((x) => {
      polygon(x, sq(-300, -100, -100, 100), { kind: 'Building', color: '#b4846a', heightCm: 450 });
      polygon(x, sq(-250, -50, -150, 50), { kind: 'Hole', depthCm: -100, color: '#c9b98f', ...FLAGS });
      polygon(x, sq(100, -100, 300, 100), { kind: 'Wall', ...FLAGS }); // a drawn wall nothing blocks: the lookdiff layer hatches it
    });
    const a = render(m);
    const b = render(m);
    expect(a.sidecar.image.rgbSha256).toBe(b.sidecar.image.rgbSha256);
    expect(JSON.stringify(a.sidecar)).toBe(JSON.stringify(b.sidecar));
    expect(render(m, { layers: 'no-look' }).sidecar.image.rgbSha256).not.toBe(a.sidecar.image.rgbSha256);
    expect(render(m, { layers: 'lookdiff' }).sidecar.image.rgbSha256).not.toBe(a.sidecar.image.rgbSha256);
  });
});

describe('lookdiff: drawn versus collision', () => {
  const house = sq(-200, -200, 200, 200);

  it('is zero when the drawn mass and an invisible collision of the same kind cover the same ground', () => {
    const lm = model(lookMap((x) => {
      polygon(x, house, { kind: 'Building', ...FLAGS });
      polygon(x, house, { kind: 'Building', invisible: true });
    }));
    expect(lm.facts).toMatchObject({ mismatchArea: 0, mismatchPieces: 0, collisionOnly: 1, drawnOnly: 1 });
  });

  it('a visible house that blocks (both) is no mismatch either', () => {
    expect(model(lookMap((x) => polygon(x, house, { kind: 'Building' }))).facts.mismatchArea).toBe(0);
  });

  it('a drawn-only mass nothing blocks is the whole mismatch; so is a collision-only wall nobody sees', () => {
    const drawnOnly = model(lookMap((x) => polygon(x, house, { kind: 'Wall', ...FLAGS }))).facts;
    expect(drawnOnly.mismatchArea).toBe(160000);
    expect(drawnOnly.mismatchPieces).toBe(1);
    const ghost = model(lookMap((x) => polygon(x, house, { kind: 'Fence', invisible: true }))).facts;
    expect(ghost.mismatchArea).toBe(160000);
  });

  it('a hole in the drawn roof over a gap in the collision is no mismatch (the door); a hole over solid collision is', () => {
    const roofWithDoor = (collision) => model(lookMap((x) => {
      polygon(x, house, { kind: 'Building', ...FLAGS });
      polygon(x, sq(-50, 100, 50, 200), { kind: 'Hole', depthCm: 0, ...FLAGS });
      for (const ring of collision) polygon(x, ring, { kind: 'Building', invisible: true });
    })).facts.mismatchArea;
    const solid = roofWithDoor([house]); // the collision has no gap where the door is cut
    expect(solid).toBe(100 * 100);
    const gap = roofWithDoor([sq(-200, -200, 200, 100), sq(-200, 100, -50, 200), sq(50, 100, 200, 200)]); // the collision leaves the same 100 x 100 gap
    expect(gap).toBe(0);
  });

  it('ignores a strip narrower than the tolerance and keeps a wider one; rocks and cliffs are not compared', () => {
    expect(LOOK_MASS_TOLERANCE).toBe(24);
    const strip = (w) => model(lookMap((x) => {
      polygon(x, sq(-200, -200, 200, 200), { kind: 'Building' });
      polygon(x, sq(-200, -200, 200, -200 + w), { kind: 'Wall', ...FLAGS }); // drawn on top of the collision... covered by the house: no difference
      polygon(x, sq(-200, 200, 200, 200 + w), { kind: 'Wall', ...FLAGS }); // a drawn strip beyond the house, w wide
    })).facts.mismatchArea;
    expect(strip(10)).toBe(0);
    expect(strip(40)).toBe(400 * 40);
    const rock = model(lookMap((x) => polygon(x, house, { kind: 'Rock', ...FLAGS }))).facts;
    expect(rock.mismatchArea).toBe(0);
  });

  it('hatches the mismatch in the picture, and only with the lookdiff layer', () => {
    const m = lookMap((x) => polygon(x, house, { kind: 'Wall', color: '#5c4125', ...FLAGS }));
    const without = render(m, { layers: 'none,ground,look', labels: 'none' });
    const withDiff = render(m, { layers: 'none,ground,look,lookdiff', labels: 'none' });
    expect(withDiff.sidecar.lookdiff).toBeUndefined(); // (the facts live in the look block)
    expect(withDiff.sidecar.look.mismatchArea).toBe(160000);
    expect(withDiff.sidecar.image.rgbSha256).not.toBe(without.sidecar.image.rgbSha256);
    expect(withDiff.sidecar.legend.map((l) => l.label)).toEqual(expect.arrayContaining([expect.stringContaining('pink hatch')]));
    // pink pixels exist inside the mass
    let pink = 0;
    for (let y = -150; y <= 150; y += 3) for (let x = -150; x <= 150; x += 3) {
      const p = worldPixel(withDiff, x, y);
      if (p[0] > 200 && p[1] < 120 && p[2] > 130) pink++;
    }
    expect(pink).toBeGreaterThan(50);
    expect(withDiff.sidecar.layers.find((l) => l.name === 'lookdiff').note).toContain('1 piece(s)');
  });
});

// ---- the command -----------------------------------------------------------------------------------

const original = { ...bakeDeps };
afterEach(() => Object.assign(bakeDeps, original));

async function setup({ look = 'parchment' } = {}) {
  const dirs = tempRoots();
  const cli = await makeCli(dirs);
  const init = await cli('init', 'demo', '--territory', 'rect:4000x4000');
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  fillDemo(dirs, 'demo', (m) => {
    if (look) m.look = look;
    seeded(m, (x) => {
      polygon(x, sq(-900, -900, -500, -600), { kind: 'Building', color: '#b4846a', heightCm: 600, ...FLAGS });
      polygon(x, sq(-700, -800, -650, -700), { kind: 'Hole', depthCm: -50, color: '#c9b98f', ...FLAGS });
    });
  });
  return { dirs, cli, work: workDir(dirs, 'demo') };
}
const layersOf = (res) => res.envelope.result.text.find((l) => l.startsWith('Layers: ')).replace(/^Layers: /, '').replace(/.$/, '');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('preview --look', () => {
  it('is a documented flag with the values auto, schematic, parchment; anything else is refused', async () => {
    const { cli } = await setup();
    const help = await cli('help', 'preview');
    expect(JSON.stringify(help.envelope.result)).toContain('"look"');
    expect(JSON.stringify(help.envelope.result)).toContain('"godot"');
    const bad = await cli('preview', 'demo', '--look', 'neon');
    expect(bad.exitCode).not.toBe(0);
    expect(bad.envelope.ok).toBe(false);
  });

  it('auto: every map shows the look layers (a map without a look is parchment); the sidecar has the look block', async () => {
    const { cli } = await setup();
    const res = await cli('preview', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(layersOf(res)).toContain('look');
    expect(layersOf(res)).not.toContain('obstacles(');
    const sidecar = readJson(res.envelope.result.sidecar);
    expect(sidecar.look).toMatchObject({ mapLook: 'parchment', holes: 1, drawnOnly: 1 });
    expect(sidecar.look.masses).toBeGreaterThanOrEqual(2); // the roof and the demo's own obstacles
    expect(res.envelope.result.lookRender).toBeUndefined();
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['png', 'preview-json']);

    const plain = await setup({ look: '' });
    const old = await plain.cli('preview', 'demo');
    expect(layersOf(old)).toContain('look');
    expect(layersOf(old)).not.toContain('obstacles(');
    expect(readJson(old.envelope.result.sidecar).look).toMatchObject({ mapLook: '' });
  });

  it('schematic shows the look layers on a map without a look too; --obstacles client keeps the player look', async () => {
    const plain = await setup({ look: '' });
    const res = await plain.cli('preview', 'demo', '--look', 'schematic');
    expect(layersOf(res)).toContain('look');
    const { cli } = await setup();
    const client = await cli('preview', 'demo', '--obstacles', 'client');
    expect(layersOf(client)).toContain('obstacles(client)');
    expect(layersOf(client)).not.toContain('look');
  });

  it('works for a dry run (--with) and for the other views', async () => {
    const { cli, dirs } = await setup({ look: '' });
    const batch = path.join(dirs.base, 'look.json');
    fs.writeFileSync(batch, JSON.stringify({ version: 1, map: 'demo', ops: [{ op: 'look.set', look: 'parchment' }] }));
    const res = await cli('preview', 'demo', '--with', batch);
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(layersOf(res)).toContain('look');
    for (const view of ['detail', 'sheet']) expect((await cli('preview', 'demo', '--view', view, '--look', 'schematic')).exitCode, view).toBe(0);
  });

  it('is read-only like every preview', async () => {
    const { cli, work } = await setup();
    const before = fs.readFileSync(path.join(work, 'map.json'), 'utf8');
    const rev = MapDocument.load(work).rev;
    await cli('preview', 'demo', '--look', 'schematic', '--layers', 'lookdiff');
    expect(fs.readFileSync(path.join(work, 'map.json'), 'utf8')).toBe(before);
    expect(MapDocument.load(work).rev).toBe(rev);
    expect(fs.readdirSync(path.join(work, 'out'))).toEqual([]);
  });
});

// ---- --look parchment, Godot stubbed -------------------------------------------------------------

const PNG_STUB = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc0000003010100c9fe92ef0000000049454e44ae426082', 'hex');

/** A stub Godot: records the calls, checks the client file exists while it runs, and writes the picture the way map_overview.gd does. */
function fakeGodot(mode = 'good', calls = []) {
  installFakeGodot(async (exe, args) => {
    if (args.includes('--import')) {
      calls.push({ exe, args });
      return mode === 'fail' ? failedRun(['import: ERROR']) : okRun(['imported']);
    }
    const clientFile = argOf(args, 'client-file');
    calls.push({ exe, args, clientText: clientFile && fs.existsSync(clientFile) ? fs.readFileSync(clientFile, 'utf8') : null, out: argOf(args, 'out') });
    if (mode === 'fail') return failedRun(['map_overview: needs a real window (drop --headless)', 'ERROR: boom']);
    if (mode === 'timeout') return timedOutRun(['still rendering']);
    if (mode === 'spawn') return unstartableRun();
    if (mode === 'nofile') return okRun(['map_overview: nothing written']);
    fs.mkdirSync(argOf(args, 'out'), { recursive: true });
    fs.writeFileSync(path.join(argOf(args, 'out'), 'overview_parchment.png'), PNG_STUB);
    return okRun(['map_overview: wrote it']);
  });
  return calls;
}

describe('preview --look parchment (Godot stubbed)', () => {
  it('runs map_overview on the compiled client file in a scratch folder and lists look.png as an artifact', async () => {
    const { cli, work } = await setup();
    const calls = fakeGodot();
    const res = await cli('preview', 'demo', '--look', 'parchment');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.exe).toBe('fake-godot');
    expect(call.args).toEqual(expect.arrayContaining(['--path', 'res://tools/map_overview.tscn', '--', '--map=demo', '--baked=0', '--look=parchment']));
    expect(call.args.some((a) => a.startsWith('--region='))).toBe(false); // the whole territory: the tool frames the map itself
    // the client file was there while Godot ran, is the compiled map in memory (it has the look), and is gone afterwards
    const client = JSON.parse(call.clientText);
    expect(client).toMatchObject({ mapId: 'demo', look: 'parchment' });
    expect(client.obstacles.some((o) => o.kind === 'Hole' && o.depth === -50)).toBe(true);
    expect(fs.existsSync(call.out)).toBe(false);
    const lookPng = path.join(work, 'preview', 'look.png');
    expect(fs.readFileSync(lookPng).equals(PNG_STUB)).toBe(true);
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['png', 'preview-json', 'look-png']);
    expect(res.envelope.artifacts[2]).toMatchObject({ path: lookPng, bytes: PNG_STUB.length });
    expect(res.envelope.result.lookRender).toMatchObject({ mode: 'parchment', status: 'ok', png: lookPng });
    expect(res.envelope.result.text.some((l) => l.startsWith('Parchment render: ') && l.includes('look.png'))).toBe(true);
    expect(readJson(res.envelope.result.sidecar).lookRender.status).toBe('ok');
    // the main picture is the schematic one and does not depend on Godot
    expect(layersOf(res)).toContain('look');
    // nothing was compiled into the work copy: the compile ran in memory
    expect(fs.readdirSync(path.join(work, 'out'))).toEqual([]);
  });

  it('an explicit window is passed to Godot as --region; --out puts the picture next to the PNG', async () => {
    const { cli, dirs } = await setup();
    const calls = fakeGodot();
    const out = path.join(dirs.base, 'pics', 'mine.png');
    const res = await cli('preview', 'demo', '--look', 'parchment', '--crop=-1000,-1000,800,600', '--out', out);
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const region = res.envelope.result.lookRender.region; // the window of the picture (the crop, grown to the aspect of the image)
    expect(calls[0].args).toContain(`--region=${region.x},${region.y},${region.w},${region.h}`);
    expect(region.x).toBeLessThanOrEqual(-1000);
    expect(region.x + region.w).toBeGreaterThanOrEqual(-200);
    expect(region.w).toBeLessThan(2000);
    expect(fs.existsSync(path.join(dirs.base, 'pics', 'mine.look.png'))).toBe(true);
  });

  it('--name puts the real render next to its main picture as <name>.look.png; two names keep two pictures', async () => {
    const { cli, work } = await setup();
    fakeGodot();
    const a = await cli('preview', 'demo', '--look', 'parchment', '--name', 'first');
    const b = await cli('preview', 'demo', '--look', 'parchment', '--name', 'second');
    expect(a.exitCode, JSON.stringify(a.envelope.diagnostics)).toBe(0);
    expect(b.exitCode).toBe(0);
    for (const n of ['first', 'second']) {
      expect(fs.existsSync(path.join(work, 'preview', `${n}.png`)), n).toBe(true);
      expect(fs.existsSync(path.join(work, 'preview', `${n}.look.png`)), n).toBe(true);
    }
    expect(a.envelope.artifacts.find((x) => x.kind === 'look-png').path).toBe(path.join(work, 'preview', 'first.look.png'));
    expect(fs.existsSync(path.join(work, 'preview', 'look.png'))).toBe(false);
  });

  it('PRV-118 (info): Godot missing falls back to the schematic picture; the run is still ok', async () => {
    const { cli, work } = await setup();
    fakeGodot();
    bakeDeps.findGodot = () => ({ exe: null, source: null, tried: ['--godot nope', 'godot on PATH'] });
    const res = await cli('preview', 'demo', '--look', 'parchment', '--godot', 'nope');
    expect(res.exitCode).toBe(0);
    const d = res.envelope.diagnostics.find((x) => x.code === 'PRV-118');
    expect(d.level).toBe('info');
    expect(d.message).toContain('--godot nope');
    for (const place of ['MAP_AGENT_GODOT', 'GODOT', 'Godot_v4.7.2-stable_win64_console.exe', 'PATH']) expect(d.hint).toContain(place);
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['png', 'preview-json']);
    expect(fs.existsSync(path.join(work, 'preview', 'look.png'))).toBe(false);
    expect(res.envelope.result.lookRender).toEqual({ mode: 'parchment', status: 'missing' });
    expect(layersOf(res)).toContain('look'); // the schematic picture is there
    expect(readJson(res.envelope.result.sidecar).warnings.some((w) => w.code === 'PRV-118')).toBe(true);
  });

  it('PRV-119 (warn): a failed, timed-out or unstartable run, or one that writes no picture, carries the log tail', async () => {
    for (const [mode, text] of [['fail', 'ERROR: boom'], ['timeout', 'timed out'], ['spawn', 'could not start'], ['nofile', 'wrote no overview_parchment.png']]) {
      const { cli, work } = await setup();
      fakeGodot(mode);
      const res = await cli('preview', 'demo', '--look', 'parchment');
      expect(res.exitCode, mode).toBe(0);
      const d = res.envelope.diagnostics.find((x) => x.code === 'PRV-119');
      expect(d, mode).toBeTruthy();
      expect(d.level).toBe('warn');
      expect(d.message, mode).toContain(text);
      expect(fs.existsSync(path.join(work, 'preview', 'look.png')), mode).toBe(false);
      expect(res.envelope.result.lookRender.status, mode).toBe('failed');
      expect(res.envelope.artifacts.map((a) => a.kind), mode).toEqual(['png', 'preview-json']);
    }
  });

  it('runs the one-time project import first when the client project was never opened, and stops when it fails', async () => {
    const { cli } = await setup();
    const calls = fakeGodot();
    bakeDeps.needsImport = () => true;
    const res = await cli('preview', 'demo', '--look', 'parchment');
    expect(res.exitCode).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0].args).toContain('--import');
    const failing = await setup();
    const calls2 = fakeGodot('fail');
    bakeDeps.needsImport = () => true;
    const bad = await failing.cli('preview', 'demo', '--look', 'parchment');
    expect(bad.envelope.diagnostics.map((d) => d.code)).toContain('PRV-119');
    expect(calls2).toHaveLength(1); // the import failed: the overview tool was not run
  });

  it('never calls Godot without --look parchment', async () => {
    const { cli } = await setup();
    const calls = fakeGodot();
    for (const argv of [[], ['--look', 'auto'], ['--look', 'schematic']]) await cli('preview', 'demo', ...argv);
    expect(calls).toHaveLength(0);
  });
});

describe('the codes', () => {
  it('PRV-118 is info and PRV-119 is warn, with the next free numbers', () => {
    expect(PRV_CODES['PRV-118'].level).toBe('info');
    expect(PRV_CODES['PRV-119'].level).toBe('warn');
  });
});

// ---- the real Godot render -----------------------------------------------------------------------

const REAL_GODOT = findGodot({ env: process.env });

describe('preview --look parchment with the real Godot', () => {
  // A window opens and the render takes about 5-20 s: it runs where Godot is installed; MAP_AGENT_SLOW=0 skips it.
  it.skipIf(!REAL_GODOT.exe || process.env.MAP_AGENT_SLOW === '0')('renders a tiny hand-made parchment map to look.png', { timeout: 280_000, retry: 1 }, async () => { // (retry: another Godot of a parallel test file may hold the project)
    const dirs = tempRoots();
    const cli = await makeCli(dirs);
    expect((await cli('init', 'demo', '--territory', 'rect:1000x800')).exitCode).toBe(0);
    const doc = MapDocument.load(workDir(dirs, 'demo'));
    seeded(doc.model, (m) => {
      m.look = 'parchment';
      m.addColorZone(sq(-500, -400, 500, 400), GROUND);
      polygon(m, sq(-300, -200, 100, 100), { kind: 'Building', color: '#b4846a', heightCm: 700, ...FLAGS });
      polygon(m, sq(-200, -120, 0, 0), { kind: 'Hole', depthCm: -40, color: '#c9b98f', ...FLAGS });
      polygon(m, sq(-60, 60, 20, 120), { kind: 'Hole', depthCm: 0, ...FLAGS });
      polygon(m, sq(200, -100, 300, 100), { kind: 'Wall', color: '#5c4125', heightCm: 350 });
      m.addPoint({ x: 0, y: 300 }, 'Spawn', 'Spawn');
    });
    doc.commit('hand-made parchment map');
    const res = await cli('preview', 'demo', '--look', 'parchment', '--godot', REAL_GODOT.exe);
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(res.envelope.diagnostics.map((d) => d.code), JSON.stringify(res.envelope.diagnostics)).not.toContain('PRV-119');
    const lookPng = res.envelope.artifacts.find((a) => a.kind === 'look-png');
    expect(lookPng, JSON.stringify(res.envelope.result.lookRender)).toBeTruthy();
    const bytes = fs.readFileSync(lookPng.path);
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(bytes.length).toBeGreaterThan(10_000);
    expect(GODOT_DEFAULT_EXE).toBeTruthy();
  });
});
