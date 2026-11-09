// Diagnostic codes of the preview track (prefix PRV-). Imported for its side effect by everything that emits them
// (the registry is global; re-registering an identical definition is fine). 001-099 errors, 101-199 warn/info.
//
// Never reuse or renumber a published code.

import { registerCodes } from '../kernel/diagnostics.js';

export const PRV_CODES = Object.freeze({
  'PRV-001': { level: 'error', summary: 'Invalid preview option (crop / center / zoom / size / grid / around / px).' },
  'PRV-002': { level: 'error', summary: 'Unknown preview layer name.' },
  'PRV-003': { level: 'error', summary: 'No shape matches any of the --around ids or names; there is nothing to frame.' },
  'PRV-004': { level: 'error', summary: 'The --diff reference cannot be resolved to an earlier map state.' },
  'PRV-005': { level: 'error', summary: 'The image could not be written.' },
  'PRV-101': { level: 'warn', summary: 'baked-stale: the saved bakedObstacles differ from the raw obstacles; the game clients draw the saved ones.' },
  'PRV-102': { level: 'warn', summary: 'skipped-polygon: a ground polygon the Godot client cannot triangulate will not appear in the game.' },
  'PRV-103': { level: 'warn', summary: 'heat-unavailable: the travel-distance field could not be computed; the heat layer was skipped.' },
  'PRV-104': { level: 'info', summary: 'labels-dropped: some labels did not fit and were left out (see the marker table).' },
  'PRV-105': { level: 'warn', summary: 'legibility: the image is wider than 1600 px, so the 7 px text may be unreadable after the viewer downscales it.' },
  'PRV-106': { level: 'warn', summary: 'outside-territory: shapes lie (partly) outside the territory.' },
  'PRV-107': { level: 'warn', summary: 'navmesh-empty: the territory inset by the padding minus the obstacles leaves no walkable area.' },
  'PRV-108': { level: 'info', summary: 'window-defaulted: no window was given, one was chosen automatically.' },
  'PRV-109': { level: 'warn', summary: 'bad-colour: a colour string could not be parsed; the shape is drawn grey.' },
  'PRV-110': { level: 'warn', summary: 'highlight-not-found: an id or name given to --highlight matches no shape.' },
  'PRV-111': { level: 'info', summary: 'heat-unreachable: walkable ground that cannot be reached from the heat origin (drawn magenta).' },
  'PRV-112': { level: 'info', summary: 'view-adjusted: the requested image size or window had to be adjusted (size capped, window grown).' },
  'PRV-113': { level: 'info', summary: 'diff-identical: the compared states have no differences in shapes.' },
  'PRV-114': { level: 'info', summary: 'issues-unavailable: the issues layer needs the validate command, which is not available.' },
  'PRV-115': { level: 'warn', summary: 'preview-degraded: the compile step behind the obstacles/navmesh layers failed; they use a fallback or are missing.' },
  'PRV-117': { level: 'warn', summary: 'decor-unchecked: the decor registry cannot be read, so the decor props are drawn without footprints (grey).' },
  'PRV-116': { level: 'info', summary: 'dry-run: the picture shows the result of a batch dry run (--with); nothing was committed.' },
  'PRV-118': { level: 'info', summary: 'godot-missing: --look parchment needs the Godot executable, which was not found; the schematic look picture is all there is.' },
  'PRV-119': { level: 'warn', summary: 'parchment-failed: the Godot render of --look parchment failed (could not start, timed out, exited with an error or wrote no picture); the schematic look picture is all there is.' },
});

registerCodes(PRV_CODES);
