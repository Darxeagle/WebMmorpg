// Every op definition of the library, in catalogue order. library.js registers this list and is never edited again: a new area adds its ops to
// ITS OWN stub list (scatterOps, paintOps, campOps, structureOps, settlementOps, waterOps, roadOps) in its own file under defs/.
//
// The area code files and the shape-type registrations are imported here too, so they are always loaded together with the ops that need them.

import '../codes.shapes.js';
import '../codes.structures.js';
import '../codes.water.js';
import '../codes.look.js';
import '../shapes/index.js';
import { primitiveOps } from './primitives.js';
import { decorOps } from './decor.js';
import { vegetationOps } from './vegetation.js';
import { editOps } from './edit.js';
import { arrayOps } from './array.js';
import { featureOps } from './feature.js';
import { scatterOps } from './scatter.js';
import { paintOps } from './paint.js';
import { campOps } from './camp.js';
import { structureOps } from './structures.js';
import { settlementOps } from './settlement.js';
import { waterOps } from './water.js';
import { roadOps } from './road.js';
import { houseOps } from './house.js';
import { treeOps } from './trees.js';
import { rockOps } from './rocks.js';
import { lookOps } from './look.js';

export const allOps = [...primitiveOps, ...editOps, ...arrayOps, ...featureOps, ...scatterOps, ...paintOps, ...campOps, ...structureOps, ...settlementOps, ...waterOps, ...roadOps, ...houseOps,
  ...treeOps, ...rockOps, ...decorOps, ...vegetationOps, ...lookOps];
