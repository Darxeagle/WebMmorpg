// Fixtures that drive a working copy through the library between CLI calls.

import path from 'node:path';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { demoModel } from './models.js';

/** Work dir of a map inside a test root. */
export const workDir = (dirs, id = 'demo') => path.join(dirs.root, id);

/**
 * Replaces the content of an initialised working copy with demoModel() (2 obstacles, Spawn, zone "Camp A"),
 * keeping its id/name/padding, and commits it.
 */
export function fillDemo(dirs, id = 'demo', mutate) {
  const doc = MapDocument.load(workDir(dirs, id));
  const demo = demoModel({ mapId: id });
  for (const key of ['obstacleRects', 'obstaclePolygons', 'grids', 'zones', 'points', 'colorZones', 'groups']) doc.model[key] = demo[key];
  if (mutate) mutate(doc.model, doc);
  doc.commit('fill demo content');
  return doc;
}
