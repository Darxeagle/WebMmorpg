// A fixture of the PUBLIC decor registry (version 1: groups -> types -> label, description, base colour, flags, footprint), so the tests never read the real
// shared/maps/decor_registry.json. It is the very data the map editor's tests use (tools/map-editor/tests/decorFixtures.js): one place, both suites.

import fs from 'node:fs';
import path from 'node:path';
import { parseDecorRegistry } from '../../lib/decor/registry.js';
import { registryJson } from '../../../map-editor/tests/decorFixtures.js';

/** The registry file as a fresh JSON object (change it freely). */
export const decorJson = () => registryJson();

/** A fresh DecorRegistry of the fixture (or of `json`). */
export function fixtureDecor(json = decorJson()) {
  return parseDecorRegistry(JSON.parse(JSON.stringify(json)), { source: 'fixture decor_registry.json' });
}

/** Writes the fixture (or `json`) as decor_registry.json into `dir` (e.g. the shared dir of a CLI test) and returns the file path. */
export function writeDecorRegistry(dir, json = decorJson()) {
  const file = path.join(dir, 'decor_registry.json');
  fs.writeFileSync(file, JSON.stringify(json, null, 2));
  return file;
}

/** One decor object as the map file holds it. */
export const decorObject = (type, x, y, extra = {}) => ({ id: `d-${type}-${x}-${y}`, type, x, y, ...extra });
