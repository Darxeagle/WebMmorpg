// stdin: { points, params, seed, threshold, radius, inverse } -> stdout: the local maxima of the irregular field, or with `inverse` the local MAXIMA OF THE INVERTED FIELD
// (the minima: the land inside the shape, where the noise is low) [[x, y, v] ...]
import { makeNoise } from '../../lib/geom/noise.js';
import { irregularField, fieldMaxima } from '../../lib/ops/shapes/irregular.js';
import { pointInRing } from '../../lib/geom/nearest.js';

let text = '';
for await (const chunk of process.stdin) text += chunk;
const { points, params, seed, threshold, radius, inverse } = JSON.parse(text);
const ring = points.map(([x, y]) => ({ x, y }));
const field = irregularField([{ points: ring, holes: [] }], makeNoise(`irregular:${seed}`), params);
if (inverse) {
  const { values, nx, ny, x0, y0, step } = field;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const inside = pointInRing({ x: x0 + i * step, y: y0 + j * step }, ring);
      values[j * nx + i] = inside ? 1 - values[j * nx + i] : -1;
    }
  }
}
const found = fieldMaxima(field, { minValue: inverse ? 1 - threshold * 0.6 : threshold * 1.15, radius });
process.stdout.write(JSON.stringify(found.map((m) => [Math.round(m.x), Math.round(m.y), Math.round(m.v * 100) / 100])));
