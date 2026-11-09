import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { renderSheet } from '../../lib/preview/sheet.js';
import { parseMapText, serializeMap } from '../../lib/doc/serialize.js';
import { Territory } from '../../lib/territory/Territory.js';
import { encodePng } from '../../lib/bridge/editorBridge.js';
import { sha256Hex } from '../../lib/kernel/hash.js';
import { tempDir } from '../helpers/tmp.js';
import { emptyModel, seeded, sq, decodePng } from './helpers.js';

const url = (rel) => pathToFileURL(path.resolve(import.meta.dirname, '..', '..', rel)).href;

function richModel() {
  return seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-1500, -1200, 1500, 1200), '#3a7a3a');
    m.addColorZone([{ x: -800, y: -200 }, { x: 900, y: 300 }, { x: 900, y: -200 }, { x: -800, y: 300 }], '#aa3333'); // a skipped bow tie
    m.addRoad([{ x: -1400, y: 600 }, { x: 0, y: 700 }, { x: 1400, y: 500 }], 60, '#b09060');
    m.addRect({ centerX: -300, centerY: -300, width: 300, height: 120, rotationDeg: 20, color: '#2a4a9a' });
    m.addRect({ centerX: 500, centerY: 100, width: 200, height: 200, rotationDeg: 0 });
    const g = m.addGrid({ centerX: 0, centerY: 0, width: 400, height: 300 }, 100);
    for (let i = 0; i < g.walls.length; i++) g.walls[i] = i % 3 !== 1;
    m.addPoint({ x: 0, y: 900 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 200, y: 880 }, 'Smith Torvin Home', 'Home');
    m.addPoint({ x: -1200, y: -900 }, 'Far Camp', 'Camp');
    m.addZone([{ x: -1400, y: -1100 }, { x: -1000, y: -1100 }, { x: -1000, y: -700 }, { x: -1300, y: -650 }], 'Camp A', 'Camp');
  });
}
const SPEC = 'blob:3600x2800:seed=21';
const OPTS = { layers: 'all', obstacles: 'both', highlight: ['Spawn', 'Camp A'], labels: 'auto', diagnostics: [{ level: 'warn', code: 'VAL-101', message: 'x', where: { kind: 'point', x: 200, y: 880 } }] };

describe('determinism', () => {
  it('the same input renders the same pixels (rgbSha256), the same sidecar and the same PNG bytes, run after run', () => {
    const text = serializeMap(richModel());
    const run = () => renderMapView(parseMapText(text).model, Territory.fromSpec(SPEC), OPTS);
    const a = run();
    const b = run();
    expect(a.sidecar.image.rgbSha256).toBe(b.sidecar.image.rgbSha256);
    expect(JSON.stringify(a.sidecar)).toBe(JSON.stringify(b.sidecar));
    expect(a.text).toEqual(b.text);
    expect(Buffer.compare(encodePng(a.width, a.height, a.rgb), encodePng(b.width, b.height, b.rgb))).toBe(0);
    // sanity: the picture is not blank, and a different input gives a different hash
    expect(new Set(a.rgb).size).toBeGreaterThan(30);
    const other = renderMapView(parseMapText(text).model, Territory.fromSpec('blob:3600x2800:seed=22'), OPTS);
    expect(other.sidecar.image.rgbSha256).not.toBe(a.sidecar.image.rgbSha256);
  });

  it('the pixel hash is identical in a separate node process', () => {
    const dir = tempDir();
    const mapFile = path.join(dir, 'map.json');
    const scriptFile = path.join(dir, 'child.mjs');
    const text = serializeMap(richModel());
    fs.writeFileSync(mapFile, text);
    fs.writeFileSync(
      scriptFile,
      [
        `import fs from 'node:fs';`,
        `import { renderMapView } from ${JSON.stringify(url('lib/preview/renderMapView.js'))};`,
        `import { renderSheet } from ${JSON.stringify(url('lib/preview/sheet.js'))};`,
        `import { parseMapText } from ${JSON.stringify(url('lib/doc/serialize.js'))};`,
        `import { Territory } from ${JSON.stringify(url('lib/territory/Territory.js'))};`,
        `const model = parseMapText(fs.readFileSync(${JSON.stringify(mapFile)}, 'utf8')).model;`,
        `const territory = Territory.fromSpec(${JSON.stringify(SPEC)});`,
        `const opts = ${JSON.stringify(OPTS)};`,
        `const a = renderMapView(model, territory, opts);`,
        `const b = renderSheet(model, territory, { highlight: ['Camp A'] });`,
        `process.stdout.write(JSON.stringify({ view: a.sidecar.image.rgbSha256, sheet: b.sidecar.image.rgbSha256, sidecar: JSON.stringify(a.sidecar).length }));`,
      ].join('\n'),
    );
    const child = spawnSync(process.execPath, [scriptFile], { encoding: 'utf8', timeout: 60_000 });
    expect(child.status, child.stderr).toBe(0);
    const theirs = JSON.parse(child.stdout);
    const model = parseMapText(text).model;
    const territory = Territory.fromSpec(SPEC);
    const mine = renderMapView(model, territory, OPTS);
    expect(theirs.view).toBe(mine.sidecar.image.rgbSha256);
    expect(theirs.sheet).toBe(renderSheet(model, territory, { highlight: ['Camp A'] }).sidecar.image.rgbSha256);
    expect(theirs.sidecar).toBe(JSON.stringify(mine.sidecar).length);
  });

  it('the PNG decodes to exactly the RGB the renderer produced (and its hash is the sidecar hash)', () => {
    const r = renderMapView(richModel(), Territory.fromSpec(SPEC), OPTS);
    const png = encodePng(r.width, r.height, r.rgb);
    const decoded = decodePng(png);
    expect(decoded.width).toBe(r.width);
    expect(decoded.height).toBe(r.height);
    expect(Buffer.compare(decoded.rgb, r.rgb)).toBe(0);
    expect(sha256Hex(decoded.rgb)).toBe(r.sidecar.image.rgbSha256);
  });

  it('only the pixels depend on the picture: another revision number changes the sidecar, not the hash', () => {
    const model = richModel();
    const t = Territory.fromSpec(SPEC);
    const a = renderMapView(model, t, { ...OPTS, info: { rev: 1, hash: 'aaa' } });
    const b = renderMapView(model, t, { ...OPTS, info: { rev: 2, hash: 'bbb' } });
    expect(a.sidecar.image.rgbSha256).toBe(b.sidecar.image.rgbSha256);
    expect(a.sidecar.map.rev).toBe(1);
    expect(b.sidecar.map.rev).toBe(2);
  });

  it('does not depend on object identity or property order: a re-parsed copy with reversed keys gives the same picture', () => {
    const text = serializeMap(richModel()); // canonical text (float road vertices are rounded like a commit does)
    const reverseKeys = (v) => (Array.isArray(v) ? v.map(reverseKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reverseKeys(v[k])])) : v);
    const t = Territory.fromSpec(SPEC);
    const a = parseMapText(text).model;
    const b = parseMapText(JSON.stringify(reverseKeys(JSON.parse(text)))).model;
    expect(renderMapView(a, t, {}).sidecar.image.rgbSha256).toBe(renderMapView(b, t, {}).sidecar.image.rgbSha256);
    expect(renderSheet(a, t, {}).sidecar.image.rgbSha256).toBe(renderSheet(b, t, {}).sidecar.image.rgbSha256);
  });
});
