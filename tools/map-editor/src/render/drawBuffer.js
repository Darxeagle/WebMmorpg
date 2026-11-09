// Small software rasterizer over a flat RGB pixel buffer — the drawing primitives render-map.mjs needs
// (filled/tinted/outlined polygons, circles, box-average downscale) that pngEncoder.js (bytes -> file)
// alone doesn't provide. Pure functions taking/returning plain `{ width, height, data }` buffers, same
// style as ../navmesh/geometry.js.
import { pointInPolygon, polygonBounds } from '../navmesh/geometry.js';

export function createBuffer(width, height, fillColor = [0, 0, 0]) {
  const buf = { width, height, data: new Uint8Array(width * height * 3) };
  for (let i = 0; i < buf.data.length; i += 3) {
    buf.data[i] = fillColor[0]; buf.data[i + 1] = fillColor[1]; buf.data[i + 2] = fillColor[2];
  }
  return buf;
}

export function setPixel(buf, x, y, [r, g, b]) {
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= buf.width || y >= buf.height) return;
  const idx = (y * buf.width + x) * 3;
  buf.data[idx] = r; buf.data[idx + 1] = g; buf.data[idx + 2] = b;
}

export function blendPixel(buf, x, y, [r, g, b], alpha) {
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= buf.width || y >= buf.height) return;
  const idx = (y * buf.width + x) * 3;
  buf.data[idx] = Math.round(buf.data[idx] * (1 - alpha) + r * alpha);
  buf.data[idx + 1] = Math.round(buf.data[idx + 1] * (1 - alpha) + g * alpha);
  buf.data[idx + 2] = Math.round(buf.data[idx + 2] * (1 - alpha) + b * alpha);
}

function forEachPixelInPolygon(buf, points, fn) {
  if (points.length < 3) return;
  const bounds = polygonBounds(points);
  const minY = Math.max(0, Math.floor(bounds.minY)), maxY = Math.min(buf.height - 1, Math.ceil(bounds.maxY));
  const minX = Math.max(0, Math.floor(bounds.minX)), maxX = Math.min(buf.width - 1, Math.ceil(bounds.maxX));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (pointInPolygon({ x: x + 0.5, y: y + 0.5 }, points)) fn(x, y);
    }
  }
}

export function fillPolygon(buf, points, color) {
  forEachPixelInPolygon(buf, points, (x, y) => setPixel(buf, x, y, color));
}

export function tintPolygon(buf, points, color, alpha) {
  forEachPixelInPolygon(buf, points, (x, y) => blendPixel(buf, x, y, color, alpha));
}

export function strokeLine(buf, x0, y0, x1, y1, color, thickness) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist));
  const half = thickness / 2;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = x0 + (x1 - x0) * t, cy = y0 + (y1 - y0) * t;
    for (let oy = -half; oy <= half; oy++) {
      for (let ox = -half; ox <= half; ox++) {
        setPixel(buf, cx + ox, cy + oy, color);
      }
    }
  }
}

export function strokePolygon(buf, points, color, thickness) {
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    strokeLine(buf, a.x, a.y, b.x, b.y, color, thickness);
  }
}

export function fillCircle(buf, cx, cy, radius, color) {
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++) {
      if (x * x + y * y <= radius * radius) setPixel(buf, cx + x, cy + y, color);
    }
  }
}

/** Box-average downscale (smoother than nearest-neighbor picking) — every `factor`x`factor` block of
 * the source buffer becomes one averaged pixel in the returned buffer. */
export function downscale(buf, factor) {
  const outW = Math.max(1, Math.floor(buf.width / factor));
  const outH = Math.max(1, Math.floor(buf.height / factor));
  const out = createBuffer(outW, outH);

  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = 0; dy < factor; dy++) {
        const sy = oy * factor + dy;
        if (sy >= buf.height) continue;
        for (let dx = 0; dx < factor; dx++) {
          const sx = ox * factor + dx;
          if (sx >= buf.width) continue;
          const idx = (sy * buf.width + sx) * 3;
          r += buf.data[idx]; g += buf.data[idx + 1]; b += buf.data[idx + 2];
          n++;
        }
      }
      const outIdx = (oy * out.width + ox) * 3;
      out.data[outIdx] = Math.round(r / n);
      out.data[outIdx + 1] = Math.round(g / n);
      out.data[outIdx + 2] = Math.round(b / n);
    }
  }
  return out;
}
