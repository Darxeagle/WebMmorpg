// Shared helpers of the preview tests: tiny synthetic maps, pixel probes, a PNG decoder.

import zlib from 'node:zlib';
import { MapModel } from '../../lib/bridge/editorBridge.js';
import { Territory } from '../../lib/territory/Territory.js';
import { withSeededIds } from '../../lib/doc/ids.js';

/** A fresh empty MapModel (padding 10, ids are seeded when you use `seeded`). */
export function emptyModel({ mapId = 'prv', name = 'Prv Test' } = {}) {
  const m = new MapModel();
  m.mapId = mapId;
  m.name = name;
  m.navMeshPadding = 10;
  return m;
}

/** Runs `fn(model)` with seeded ids so that the content is byte-stable. */
export function seeded(model, fn, seed = 'prv-test') {
  withSeededIds(seed, () => fn(model));
  return model;
}

export const rectTerritory = (w = 400, h = w) => Territory.fromSpec(`rect:${w}x${h}`);

export const sq = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** [r,g,b] of the image pixel at integer position. */
export function pixelAt(res, x, y) {
  const i = (y * res.width + x) * 3;
  return [res.rgb[i], res.rgb[i + 1], res.rgb[i + 2]];
}

/** [r,g,b] at the image pixel that shows the world point. */
export function worldPixel(res, wx, wy) {
  const p = res.viewport.toPx({ x: wx, y: wy });
  return pixelAt(res, Math.floor(p.x), Math.floor(p.y));
}

export const near = (a, b, tol = 2) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

/** Decodes the PNGs our encoder writes (8-bit RGB, filter 0) into { width, height, rgb }. */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 2) throw new Error('unexpected PNG format');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  const rgb = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    if (raw[y * (stride + 1)] !== 0) throw new Error('unexpected PNG filter');
    raw.copy(rgb, y * stride, y * (stride + 1) + 1, (y + 1) * (stride + 1));
  }
  return { width, height, rgb };
}
