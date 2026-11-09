// A fixture of the PUBLIC ground palette (version 1: a flat list of { id, label, color, note, feather, edge, height?, shade } and a top-level note; the cobble has no edge fields on purpose: they are optional for the reader; only granite has a height), so the tests never read the real
// shared/maps/ground_palette.json. Same shape the real file has; the colours are a few of the real ones.

import fs from 'node:fs';
import path from 'node:path';
import { parsePalette } from '../../lib/ground/palette.js';

export const FIXTURE_JSON = Object.freeze({
  version: 1,
  colors: [
    { id: 'meadow', label: 'Meadow', color: '#6f8a51', note: 'mid green: grass, lawns', feather: 96, edge: 0.38, shade: 'Soft, wide edge.' },
    { id: 'dry_grass', label: 'Dry grass', color: '#d4aa68', note: 'straw yellow: steppe, hay', feather: 96, edge: 0.42, shade: 'Soft edge.' },
    { id: 'packed_earth', label: 'Packed earth', color: '#93816a', note: 'grey-brown: yards, bare ground', feather: 0, edge: 0, shade: 'Crisp, no dark rim.' },
    { id: 'dirt_road', label: 'Dirt road', color: '#c19667', note: 'light brown: roads and paths', feather: 56, edge: 1, shade: 'Strongest dark edge. Stack 2-3 washes.' },
    { id: 'cobble', label: 'Cobble', color: '#afa08a', note: 'warm grey: cobbled streets' },
    { id: 'granite', label: 'Granite', color: '#8c8f93', note: 'cool grey: rock, cliffs', feather: 24, edge: 0.7, height: 600, shade: 'Raised rock: casts a shadow south-east.' },
  ],
  note: 'Optional per-zone fields: feather (px) and edge (strength). Leave them out and the client uses the nearest palette colour.',
});

/** A fresh Palette of the fixture (or of `json`). */
export function fixturePalette(json = FIXTURE_JSON) {
  return parsePalette(JSON.parse(JSON.stringify(json)), { source: 'fixture ground_palette.json' });
}

/** Writes the fixture (or `json`) as ground_palette.json into `dir` (e.g. the shared dir of a CLI test) and returns the file path. */
export function writeFixturePalette(dir, json = FIXTURE_JSON) {
  const file = path.join(dir, 'ground_palette.json');
  fs.writeFileSync(file, JSON.stringify(json, null, 2));
  return file;
}
