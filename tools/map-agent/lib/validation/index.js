// Public surface of the validation track (library use: tests, the ops track's post-apply hook, later composites).
//
//   import { validateMap, runValidation, contextFor, travelField } from '../validation/index.js';

export { runValidation, validateMap, DEFAULT_OPTIONS } from './validate.js';
export { contextFor, MapContext, clearContextCache, contextCacheSize } from './context.js';
export { travelField, travelFieldOfContext, sampleField, fieldSummary, fieldGaps, marchMask, SPEED_UNITS_PER_SEC, DEFAULT_CELL } from './field.js';
export { buildReport, formatReportText, compareReports, findingToDiagnostic, makeFinding, sortFindings, REPORT_SCHEMA } from './report.js';
export { CHECKS, STRICT_PROMOTED, codeOf } from './codes.js';
export { ALL_CHECKS } from './checks/index.js';
export { findNarrowPassages, findThinPockets, findSealedGaps, LADDER, DEFAULT_MIN_CORRIDOR } from './passages.js';
export { loadServerConfig, configRefs } from './checks/contract.js';
export { Domain, shortestPath } from '../geom/visibility.js';
