// The op library: importing this module registers every op and every static format checker. The list of ops lives in defs/index.js (each area
// adds its ops to its own list there), so this file does not change when an area is added.

import './points.js';
import './shapeSpec.js';
import './selectors.js';
import './order.js';
import { defineOps } from './registry.js';
import { allOps } from './defs/index.js';

defineOps(allOps);

export { getOp, opNames, opSchemas, opObjectSchema, listOps, checkOpParams, COMMON_PARAMS } from './registry.js';
