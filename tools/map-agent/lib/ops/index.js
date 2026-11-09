// Public API of the placement-ops track (R1). The `apply` command (lib/commands/apply.js) is a thin wrapper over
// these; the later MCP wrapper and the docs derive from listOps().
//
//   listOps() / opNames() / opSchemas()   the op catalogue as data (name, kind, params, JSON schema, example)
//   prepareBatch / readBatchFile / prepareSingleOp   batch parsing + static validation (path-qualified errors)
//   runBatch                              run a prepared batch on a working MapModel (no I/O)
//   applyBatch                            apply a prepared batch to a document: one commit, or a dry run (the apply command)
//   resolveShape / evalTarget             the ShapeSpec resolver and the selector grammar, for other tracks
//   OPS_CODES                             the OPS- diagnostic codes (registered on import)

export { listOps, opNames, opSchemas, getOp, COMMON_PARAMS } from './library.js';
export { prepareBatch, readBatchFile, prepareSingleOp, TERRITORY_POLICIES } from './batch.js';
export { runBatch } from './engine.js';
export { applyBatch } from './applyBatch.js';
export { resolveShape, checkShapeSpec, SHAPE_TYPES, shapeTypeNames } from './shapeSpec.js';
export { registerShapeType } from './shapeRegistry.js';
export { evalTarget, checkTarget, SELECTOR_KEYS, SHAPE_KINDS } from './selectors.js';
export { snapshotModel, diffSnapshots } from '../doc/diff.js';
export { OPS_CODES, CODE_HINTS, registerOpsCodes } from './codes.js';
export { ROLE_WORDS } from './roles.js';
