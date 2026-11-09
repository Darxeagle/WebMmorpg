// Public API of the preview track (the command lib/commands/preview.js is a thin wrapper around this).
//
//   renderMapView(model, territory, opts)   one picture: { width, height, rgb, sidecar, text, diagnostics }
//   renderSheet(model, territory, opts)     overview + detail windows in one image (<= 2000 px)
//   renderBeforeAfter(after, territory, base, opts)   before | after of the same window
//   describeView / describeSheet            the plain-text summaries
//   diffModels / loadSnapshot               entity-level diff, older states of a working copy
//   resolveLayers / LAYER_NAMES / PRESETS   which layers a view draws
//   resolveWindow / makeViewport            windows and the world <-> pixel transform
//
// Pixels: `rgb` is a Buffer (3 bytes per pixel); encode with encodePng from the editor bridge.

export { renderMapView, SIDECAR_VERSION } from './renderMapView.js';
export { renderSheet, renderBeforeAfter, composeSheet, autoWindows, describeSheet, sheetTileSize } from './sheet.js';
export { describeView } from './describe.js';
export { diffModels, diffEntries, loadSnapshot, filterDiff, parseDiffKinds, DIFF_KIND_NAMES } from './diff.js';
export { resolveLayers, LAYER_NAMES, LAYER_HELP, PRESETS, DEFAULT_SIZES } from './presets.js';
export { resolveWindow, resolveRefs, clusterBoxes } from './window.js';
export { makeViewport, transformBlock, MAX_EDGE } from './viewport.js';
export { heatStats } from './heat.js';
export { PRV_CODES } from './codes.js';
