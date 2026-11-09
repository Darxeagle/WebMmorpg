// Bridges the vendored UMD/CJS Clipper library (clipper.cjs — kept as .cjs so Node's module loader
// doesn't misdetect it as ESM under this package's "type": "module") into a plain ES import.
// In the browser, index.html loads clipper.cjs via a classic (non-module) <script> tag first, which
// sets `window.ClipperLib`; module scripts always run after that, so it's already there by the time
// this file executes. In Node (used by standalone map-generation scripts), no such global exists, so
// fall back to requiring the file directly.
let ClipperLib = globalThis.ClipperLib;
if (!ClipperLib) {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  ClipperLib = require('./clipper.cjs');
}

export default ClipperLib;
