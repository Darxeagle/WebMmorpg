// Diagnostic codes of the query track (QRY-NNN). 001-099 errors, 101-199 warnings/info. Registered on import.

import { registerCodes } from '../kernel/diagnostics.js';

export const QUERY_CODES = {
  'QRY-001': { level: 'error', summary: 'Invalid query arguments (a required flag is missing or out of range).' },
  'QRY-002': { level: 'error', summary: 'No object with that id or name.' },
  'QRY-003': { level: 'error', summary: 'The query needs the compiled walkable area, but the map could not be compiled (no territory, or the bake failed).' },
  'QRY-004': { level: 'error', summary: 'No travel origin: the map has no point named "Spawn" and no origin was given.' },
  'QRY-005': { level: 'error', summary: 'The ground palette (shared/maps/ground_palette.json) is missing or not a valid version 1 file.' },
  'QRY-006': { level: 'error', summary: 'The decor registry (shared/maps/decor_registry.json) is missing or not a valid version 1 file.' },
  'QRY-101': { level: 'warn', summary: 'An endpoint was not on walkable ground and was moved to the nearest walkable point.' },
  'QRY-102': { level: 'warn', summary: 'The exact path search hit its cap; the result is a raster approximation.' },
  'QRY-103': { level: 'info', summary: 'The result list was limited; use --limit / --offset to see more.' },
  'QRY-104': { level: 'warn', summary: 'The name matches several objects; all of them are returned.' },
  'QRY-105': { level: 'warn', summary: '--bbox (two corners) looks like it was written as x,y,w,h; the answer is for the corner reading (use --rect for x,y,w,h).' },
};

registerCodes(QUERY_CODES);
