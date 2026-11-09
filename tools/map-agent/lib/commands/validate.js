import path from 'node:path';
import { MAP_PARAM } from '../cli/params.js';
import { contextFor } from '../validation/context.js';
import { runValidation } from '../validation/validate.js';
import { formatReportText, reportSummary } from '../validation/report.js';
import { fitSummary } from '../query/summary.js';
import { DEFAULT_MIN_CORRIDOR } from '../validation/passages.js';
import { decorFileForContext } from '../decor/registry.js';

/** @type {import('./_registry.js').Command} */
export default {
  name: 'validate',
  summary: 'Check a map: data shape, geometry, territory, naming contract, walkable / reachable ground, zones, obstacles. Errors block publish; --strict also blocks unreachable points, too narrow passages and stale baked obstacles. Read-only.',
  params: {
    map: MAP_PARAM,
    level: { type: 'string', enum: ['cheap', 'full'], default: 'full', description: "'full' runs every check (~0.3 s on a big map); 'cheap' only schema, geometry, territory, spawn naming and reachability (~0.1 s, what apply runs after each batch)" },
    strict: { type: 'boolean', description: 'turn unreachable/unwalkable points, unreachable zones, narrow passages, sealed gaps and stale baked obstacles from warnings into errors' },
    lint: { type: 'boolean', description: 'also run the composition lint metrics (cover ratio, empty blobs, size/rotation variety, regularity, symmetry, palette): info only' },
    config: { type: 'string', description: 'server config directory (server/src/Data/config): also cross-checks zone/point names the game data references; skipped when absent' },
    minCorridor: { type: 'integer', default: DEFAULT_MIN_CORRIDOR, min: 1, max: 2000, description: 'minimum corridor width between obstacles in authored units (default 75; the navmesh keeps navMeshPadding clear on each side)' },
  },
  mutates: false,
  async run(ctx, args) {
    // a missing territory is reported as a finding (terr.no_territory); the checks that do not need it still run
    const { territory, error } = ctx.tryTerritory();
    const territoryError = error?.message;
    const mctx = contextFor(ctx.doc.model, territory, { extras: ctx.doc.extras, mapId: ctx.map, decorRegistry: decorFileForContext(ctx) });
    const { report, diagnostics } = runValidation(mctx, {
      level: args.level,
      strict: args.strict === true,
      lint: args.lint === true,
      config: args.config ? path.resolve(ctx.cwd, args.config) : null,
      minCorridor: args.minCorridor,
      territoryError,
    });
    // `summary`: ok, counts by level and by check, the first lines with coordinates: stays inline when the full report is spilled to a file
    // the envelope puts the returned summary in result.summary (replacing the report's own counts there): `counts` keeps the complete ones
    return { result: { ...report, counts: report.summary, text: formatReportText(report) }, diagnostics, ok: report.ok, summary: fitSummary(reportSummary(report), { keep: ['ok', 'errors', 'warnings', 'info', 'top'] }) };
  },
};
