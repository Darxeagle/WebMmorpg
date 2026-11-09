// The validation runner: picks the checks for a level, runs them against one MapContext, applies --strict and the
// per-check cap, and builds the report + the diagnostics list. Pure and read-only: it never touches the working copy.
//
//   runValidation(ctx, options) -> { report, findings, diagnostics, timingMs }
//   validateMap(model, territory, options) -> same, building (or reusing) the cached MapContext itself
//
// Levels: 'full' = every check that can run; 'cheap' = the subset the ops track runs after every apply batch
// (schema, geometry, territory, spawn naming, compile sanity, reachability from Spawn): ~0.1 s on the real map.

import path from 'node:path';
import { DEFAULT_DECORATIVE_POINT_KINDS } from '../kernel/contract.js';
import { VERTEX_LIMIT, OBSTACLE_LIMIT, DECOR_LIMIT, DECOR_WARN, BLOCKING_DECOR_WARN } from '../kernel/limits.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import { STRICT_PROMOTED, CHECK_CRASH_CODE } from './codes.js';
import { contextFor } from './context.js';
import { ALL_CHECKS, matchesSelector } from './checks/index.js';
import { featureTags } from './checks/util.js';
import { loadServerConfig, configRefs } from './checks/contract.js';
import { DEFAULT_MIN_CORRIDOR } from './passages.js';
import { buildReport, aggregateFindings, diagnosticsOf, formatReportText, sortFindings } from './report.js';
import { countShapes } from '../doc/shapes.js';
import { mapStats } from './stats.js';

/**
 * @typedef {object} ValidateOptions
 * @property {'cheap'|'full'} [level]            default 'full'
 * @property {boolean} [strict]                  promote STRICT_PROMOTED warnings to errors
 * @property {boolean} [lint]                    also run the lint.* composition metrics
 * @property {string} [config]                   server config directory (enables contract.*); resolved against `cwd`
 * @property {object} [configData]               an already loaded config (loadServerConfig) instead of `config`
 * @property {string} [cwd]                      base for a relative `config`
 * @property {number} [minCorridor]              minimum corridor width in authored units (default 75)
 * @property {string[]} [decorativePointKinds]   point kinds exempt from walkable/reachable/unique rules (default ['Tower'])
 * @property {number} [maxFindingsPerCheck]      findings listed per check (default 50; the rest is counted in data.more)
 * @property {string[]} [only]                   run only these check ids / "prefix.*" selectors
 * @property {string[]} [skip]                   do not run these check ids / selectors
 * @property {Record<string, 'off'|'error'|'warn'|'info'>} [severityOverrides]  per id / prefix.* override ('off' drops it)
 * @property {string} [territoryError]           why the territory could not be loaded (for terr.no_territory)
 * @property {number} [vertexLimit] @property {{colorZones:number,obstacles:number,decor:number,decorWarn:number,blockingDecor:number}} [limits]
 * @property {number} [fallbackProbability] @property {number} [defaultSlots] @property {number} [campSpacing]
 * @property {number} [lintEmptyBlobRadius]
 */

export const DEFAULT_OPTIONS = Object.freeze({
  level: 'full',
  strict: false,
  lint: false,
  config: null,
  minCorridor: DEFAULT_MIN_CORRIDOR,
  decorativePointKinds: DEFAULT_DECORATIVE_POINT_KINDS,
  maxFindingsPerCheck: 50,
  vertexLimit: VERTEX_LIMIT,
  limits: Object.freeze({ obstacles: OBSTACLE_LIMIT, decor: DECOR_LIMIT, decorWarn: DECOR_WARN, blockingDecor: BLOCKING_DECOR_WARN }),
  fallbackProbability: 0.01,
  defaultSlots: 8,
  campSpacing: 40,
  lintEmptyBlobRadius: 600,
});

function collectStats(ctx) {
  return { counts: countShapes(ctx.model), ...(mapStats(ctx) ?? {}) };
}

function crashFinding(id, err) {
  const message = asciiSafe(`check ${id} failed to run: ${err?.message ?? err}`);
  return { id: 'validation.check_crashed', code: CHECK_CRASH_CODE, severity: 'error', message, subject: null, location: null, data: { check: id }, suggest: null, fingerprint: `validation.check_crashed|${id}|` };
}

/** "kind#name" of every name that more than one shape of that kind carries (two rects called "Woodpile"). */
function duplicateNames(ctx) {
  const ids = new Map();
  let shapes;
  try {
    shapes = ctx.shapes;
  } catch {
    return new Set(); // a context the checks cannot digest (they report it as VAL-099): nothing to disambiguate
  }
  for (const shape of shapes) {
    if (shape.name === '' || shape.kind === 'bakedObstacle') continue;
    const key = `${shape.kind}#${shape.name}`;
    if (!ids.has(key)) ids.set(key, new Set());
    ids.get(key).add(shape.id);
  }
  return new Set([...ids].filter(([, set]) => set.size > 1).map(([key]) => key));
}

/**
 * A finding that names its subject by a name that is not unique in the map ("rect \"Woodpile\"" twice) must say WHICH one: the index,
 * the id and the position are appended. Names that are unique stay as they are.
 */
function disambiguate(f, duplicates) {
  const subject = f.subject;
  if (!subject?.name || !duplicates.has(`${subject.kind}#${subject.name}`)) return f;
  const id8 = subject.id ? String(subject.id).slice(0, 8) : '';
  if (id8 !== '' && f.message.includes(id8)) return f;
  const parts = [`${subject.kind}${subject.index !== undefined ? ` #${subject.index}` : ''}`, ...(id8 !== '' ? [`id ${id8}`] : []), ...(f.location ? [`at ${f.location.x},${f.location.y}`] : [])];
  return { ...f, message: asciiSafe(`${f.message} [the name is not unique: ${parts.join(', ')}]`) };
}

/** Checks whose ONE finding speaks for many shapes (its subject is only the first of them): naming that shape's feature would mislead. */
const ROLLUP_CHECKS = new Set(['obst.flags_effective']);

/**
 * A finding about a shape that an op made names the FEATURE it belongs to (the ops-owned group, `camp-n~ashen-camp-north~halo`): the tag path is on the subject
 * (`subject.feature`, so `where.feature`) and at the end of the message, so the agent knows which `as` to edit. Loose shapes (no ops-owned group) are left as they are.
 * @param {import('./report.js').Finding} f
 * @param {Map<string, string>} tags shape id -> feature tag (checks/util.js featureTags)
 */
function attribute(f, tags) {
  const tag = f.subject?.id !== undefined && !ROLLUP_CHECKS.has(f.id) ? tags.get(f.subject.id) : undefined;
  if (tag === undefined) return f;
  return { ...f, subject: { ...f.subject, feature: tag }, message: asciiSafe(`${f.message} [feature: ${tag}]`) };
}

/** featureTags of a context the checks may not have been able to digest (a crashed check is reported as such): nothing to attribute then. */
function safeFeatureTags(ctx) {
  try {
    return featureTags(ctx);
  } catch {
    return new Map();
  }
}

function overrideFor(overrides, id) {
  if (!overrides) return undefined;
  if (id in overrides) return overrides[id];
  let best;
  for (const [sel, level] of Object.entries(overrides)) if (sel.endsWith('*') && id.startsWith(sel.slice(0, -1)) && (best === undefined || sel.length > best[0].length)) best = [sel, level];
  return best ? best[1] : undefined;
}

/**
 * Runs the validation checks.
 * @param {import('./context.js').MapContext} ctx
 * @param {ValidateOptions} [options]
 * @returns {{ report: ReturnType<typeof buildReport>, findings: import('./report.js').Finding[], diagnostics: import('../kernel/diagnostics.js').Diagnostic[], timingMs: Record<string, number> }}
 */
export function runValidation(ctx, options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options, limits: { ...DEFAULT_OPTIONS.limits, ...(options.limits ?? {}) } };
  const level = o.level === 'cheap' ? 'cheap' : 'full';
  const t0 = performance.now();

  let configData = o.configData ?? null;
  if (!configData && o.config) configData = loadServerConfig(path.resolve(o.cwd ?? process.cwd(), o.config));
  // unreadable config files are reported by contract.config_unreadable; the readable rows are still cross-checked
  const refs = configData ? configRefs(configData, ctx.model.mapId) : null;
  const opts = { ...o, level, decorativeKinds: new Set(o.decorativePointKinds), config: configData, configRefs: refs };

  const checksRun = [];
  const checksSkipped = [];
  const raw = [];
  const timingMs = {};
  for (const c of ALL_CHECKS) {
    if (o.only && !o.only.some((s) => matchesSelector(c.id, s))) continue;
    if (o.skip && o.skip.some((s) => matchesSelector(c.id, s))) continue;
    if (level === 'cheap' && !c.cheap) continue;
    if (c.lint && !o.lint) {
      checksSkipped.push({ id: c.id, reason: 'lint off (use --lint)' });
      continue;
    }
    if (c.config && !configData) {
      checksSkipped.push({ id: c.id, reason: 'no --config' });
      continue;
    }
    if (c.territory && !ctx.territory) {
      checksSkipped.push({ id: c.id, reason: 'no territory' });
      continue;
    }
    const start = performance.now();
    try {
      const found = c.run(ctx, { ...opts, territoryError: o.territoryError });
      for (const f of found) raw.push(f);
    } catch (err) {
      raw.push(crashFinding(c.id, err));
    }
    timingMs[c.id] = Math.round((performance.now() - start) * 100) / 100;
    checksRun.push(c.id);
  }

  // a name that is not unique says which shape it means; then severity overrides ('off' drops a finding), then --strict promotion
  const duplicates = duplicateNames(ctx);
  const tags = raw.length > 0 ? safeFeatureTags(ctx) : new Map();
  let findings = [];
  for (const f0 of raw) {
    const f = attribute(disambiguate(f0, duplicates), tags);
    const ov = overrideFor(o.severityOverrides, f.id);
    if (ov === 'off') continue;
    let g = ov ? { ...f, severity: ov } : f;
    if (o.strict && g.severity === 'warn' && STRICT_PROMOTED.includes(g.id)) g = { ...g, severity: 'error', strict: true };
    findings.push(g);
  }
  findings = sortFindings(findings);

  // per-check cap: the rest is folded into data.more of the last listed finding
  const shown = [];
  const perCheck = new Map();
  for (const f of findings) perCheck.set(f.id, (perCheck.get(f.id) ?? 0) + 1);
  const taken = new Map();
  for (const f of findings) {
    const n = (taken.get(f.id) ?? 0) + 1;
    taken.set(f.id, n);
    if (n > o.maxFindingsPerCheck) continue;
    const total = perCheck.get(f.id);
    shown.push(n === o.maxFindingsPerCheck && total > n ? { ...f, data: { ...f.data, more: total - n } } : f);
  }

  const t = ctx.territory;
  const inputs = {
    padding: ctx.padding,
    territory: t ? { kind: t.kind, spec: t.spec, fingerprint: t.fingerprint, polygons: t.polygons.length, vertices: t.polygons.reduce((n, p) => n + p.length, 0), area: Math.round(t.area), bounds: t.bounds } : null,
    minCorridor: opts.minCorridor,
    decorativePointKinds: [...opts.decorativeKinds].sort(),
    config: configData ? configData.dir : null,
    maxFindingsPerCheck: o.maxFindingsPerCheck,
  };
  // many findings of one check fold into ONE diagnostic / text line (the JSON findings stay complete up to the cap above)
  const aggregated = aggregateFindings(findings);
  const report = buildReport({ mapId: ctx.model.mapId, level, strict: o.strict === true, lint: o.lint === true, inputs, findings, shown, aggregated, checksRun, checksSkipped, stats: collectStats(ctx) });
  const diagnostics = diagnosticsOf(findings, aggregated);
  timingMs.total = Math.round((performance.now() - t0) * 100) / 100;
  return { report, findings, diagnostics, timingMs };
}

/**
 * Convenience: validates a MapModel + Territory (the cached context is built or reused).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../territory/Territory.js').Territory|null} territory
 * @param {ValidateOptions & { extras?: Record<string, unknown>, mapId?: string|null }} [options]
 */
export function validateMap(model, territory, options = {}) {
  const { extras, mapId, decorRegistry, ...rest } = options;
  return runValidation(contextFor(model, territory, { extras, mapId: mapId ?? null, decorRegistry }), rest);
}

export { formatReportText };
