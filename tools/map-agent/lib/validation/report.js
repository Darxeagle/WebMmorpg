// Findings and the validation report ("map-validation-report/1").
//
//   Finding = { id, code, severity, message, subject, location, data, suggest?, fingerprint, strict? }
//     id        stable check id ("reach.point_unreachable")        code  its diagnostic code ("VAL-151")
//     severity  'error' | 'warn' | 'info'                           message  one ASCII line
//     subject   { kind, id?, name?, index? } | null                 location { x, y, bbox? } (world units, Y down) | null
//     data      check-specific numbers (rounded)                    suggest  { text, nearestWalkable? } | null
//     fingerprint  "id|subject|x,y" - stable across edits that do not touch the finding (compareReports)
//     strict    true when --strict promoted a warning to an error
//
// Reports contain no timestamps and no timings: the same input gives byte-identical JSON and text. Findings are
// sorted by severity (error, warn, info), id, subject, location.
//
// Noise control: a check that fires for many shapes would drown the few findings that matter, so from AGGREGATE_FROM findings
// of ONE check at ONE severity the text form and the diagnostics carry a single line / diagnostic for the group (the true count,
// the worst finding, up to three more places). The JSON `findings` keep every finding (per-check cap, see validate.js) and
// `aggregated` lists the groups; the `summary` counts are always the true numbers.

import { diag, asciiSafe } from '../kernel/diagnostics.js';
import { CHECKS, codeOf } from './codes.js';

/** @typedef {import('../kernel/diagnostics.js').Level} Level */

export const REPORT_SCHEMA = 'map-validation-report/1';

/**
 * @typedef {object} Finding
 * @property {string} id
 * @property {string} code
 * @property {Level} severity
 * @property {string} message
 * @property {{ kind: string, id?: string, name?: string, index?: number, feature?: string }|null} subject ('feature': the tag path of the ops-owned feature the shape belongs to, validate.js)
 * @property {{ x: number, y: number, bbox?: { minX: number, minY: number, maxX: number, maxY: number } }|null} location
 * @property {Record<string, unknown>} data
 * @property {{ text?: string, nearestWalkable?: { x: number, y: number, distance: number } }|null} suggest
 * @property {string} fingerprint
 * @property {boolean} [strict]
 */

const RANK = { error: 0, warn: 1, info: 2 };

/** From this many findings of one check and severity on, they are ONE diagnostic / text line (a few individual lines read better below). */
export const AGGREGATE_FROM = 4;
/** How many places beyond the worst one an aggregate lists. */
export const AGGREGATE_EXAMPLES = 3;

/** Name for messages: ASCII-safe, quoted. @param {string} name */
export const q = (name) => `"${asciiSafe(name)}"`;

/** Rounds to `digits` decimals (default 0). */
export const round = (v, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/** Thousands-grouped integer for messages. @param {number} v */
export const num = (v) => String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * Builds a finding. `severity` defaults to the catalogue level of the check.
 * @param {string} id check id from the catalogue
 * @param {string} message
 * @param {{ severity?: Level, subject?: Finding['subject'], location?: Finding['location'], data?: object, suggest?: Finding['suggest'], weight?: number }} [extra]
 *   weight: how bad this finding is next to the others OF THE SAME CHECK (higher = worse); only used to pick the "worst" one when
 *   many findings of a check are folded into one diagnostic (aggregateFindings). Omit it when the order does not matter.
 * @returns {Finding}
 */
export function makeFinding(id, message, { severity, subject = null, location = null, data = {}, suggest = null, weight } = {}) {
  const code = codeOf(id);
  const loc = location && Number.isFinite(location.x) && Number.isFinite(location.y) ? { ...location, x: Math.round(location.x), y: Math.round(location.y) } : null;
  const who = subject ? subject.id ?? subject.name ?? '' : '';
  return {
    id,
    code,
    severity: severity ?? CHECKS[id].level,
    message: asciiSafe(message),
    subject,
    location: loc,
    data,
    suggest,
    ...(Number.isFinite(weight) ? { weight: Math.round(weight * 1000) / 1000 } : {}),
    fingerprint: `${id}|${who}|${loc ? `${loc.x},${loc.y}` : ''}`,
  };
}

/** Deterministic ordering of findings. @param {Finding[]} findings @returns {Finding[]} a sorted copy */
export function sortFindings(findings) {
  const key = (f) => f.subject?.name ?? f.subject?.id ?? '';
  return [...findings].sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) ||
      (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) ||
      (a.location?.y ?? 0) - (b.location?.y ?? 0) ||
      (a.location?.x ?? 0) - (b.location?.x ?? 0) ||
      (a.message < b.message ? -1 : a.message > b.message ? 1 : 0),
  );
}

/** Counts findings by severity and by check id. @param {Finding[]} findings */
export function summarize(findings) {
  const summary = { errors: 0, warnings: 0, info: 0, byCheck: {} };
  for (const f of findings) {
    if (f.severity === 'error') summary.errors++;
    else if (f.severity === 'warn') summary.warnings++;
    else summary.info++;
    summary.byCheck[f.id] = (summary.byCheck[f.id] ?? 0) + 1;
  }
  summary.byCheck = Object.fromEntries(Object.entries(summary.byCheck).sort(([a], [b]) => (a < b ? -1 : 1)));
  return summary;
}

/**
 * Finding -> the toolkit's Diagnostic (so the CLI envelope, publish and the preview can use it). `where` carries the
 * marker position for anything that has a location.
 * @param {Finding} f
 * @returns {import('../kernel/diagnostics.js').Diagnostic}
 */
export function findingToDiagnostic(f) {
  return diag(f.code, `${f.id}: ${f.message}`, { level: f.severity, where: whereOf(f), hint: hintOf(f) });
}

/** The diagnostic `where` of a finding (or of an aggregate's worst / example entry: { subject, location }). */
function whereOf(f) {
  /** @type {import('../kernel/diagnostics.js').Where} */
  const where = { kind: f.subject?.kind ?? 'map' };
  if (f.subject?.id) where.id = f.subject.id;
  if (f.subject?.name) where.name = f.subject.name;
  if (f.subject?.index !== undefined) where.index = f.subject.index;
  if (f.subject?.feature) where.feature = f.subject.feature;
  if (f.location) {
    where.x = f.location.x;
    where.y = f.location.y;
  }
  return where;
}

function hintOf(f) {
  const hintParts = [];
  if (f.suggest?.text) hintParts.push(f.suggest.text);
  if (f.strict) hintParts.push('blocking because of --strict');
  return hintParts.length > 0 ? hintParts.join('; ') : undefined;
}

/**
 * One check at one severity, folded into one line (see AGGREGATE_FROM).
 * @typedef {object} Aggregate
 * @property {string} id
 * @property {string} code
 * @property {Level} severity
 * @property {number} count how many findings of this check and severity there are (the true count, also beyond the per-check cap)
 * @property {boolean} [strict] promoted by --strict
 * @property {{ message: string, subject: Finding['subject'], location: Finding['location'], suggest: Finding['suggest'] }} worst the worst finding (highest `weight`, else the first in report order)
 * @property {Array<{ subject: Finding['subject'], location: Finding['location'] }>} examples up to AGGREGATE_EXAMPLES more places, next worst first
 */

/**
 * Folds the findings of every check that fires AGGREGATE_FROM times or more at one severity into one aggregate each.
 * Deterministic: the input order is the report order; the worst finding is the one with the highest `weight` (ties: the first).
 * @param {Finding[]} findings sorted, uncapped
 * @param {{ from?: number }} [opts]
 * @returns {Aggregate[]} in the order of each group's first finding
 */
export function aggregateFindings(findings, { from = AGGREGATE_FROM } = {}) {
  const groups = new Map();
  for (const f of findings) {
    const key = `${f.id}|${f.severity}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  const out = [];
  for (const items of groups.values()) {
    const threshold = CHECKS[items[0].id]?.aggregateFrom ?? from;
    if (items.length < threshold) continue;
    const ranked = items.map((f, i) => ({ f, i })).sort((a, b) => (b.f.weight ?? 0) - (a.f.weight ?? 0) || a.i - b.i).map((e) => e.f);
    const worst = ranked[0];
    out.push({
      id: worst.id,
      code: worst.code,
      severity: worst.severity,
      count: items.length,
      ...(items.some((f) => f.strict) ? { strict: true } : {}),
      worst: { message: worst.message, subject: worst.subject, location: worst.location, suggest: worst.suggest },
      examples: ranked.slice(1, 1 + AGGREGATE_EXAMPLES).map((f) => ({ subject: f.subject, location: f.location })),
    });
  }
  return out;
}

/**
 * The ONE diagnostic of an aggregate: message "<id> x<count>: <worst message>", `where` = the worst finding, `examples` = more places.
 * @param {Aggregate} a
 */
export function aggregateToDiagnostic(a) {
  return diag(a.code, `${a.id} x${a.count}: ${a.worst.message}`, {
    level: a.severity,
    where: whereOf(a.worst),
    hint: hintOf({ suggest: a.worst.suggest, strict: a.strict }),
    count: a.count,
    examples: a.examples.map(whereOf),
  });
}

/**
 * The diagnostics of a validation: one per finding, except that every aggregated group is ONE diagnostic placed where its first
 * finding would be.
 * @param {Finding[]} findings sorted, uncapped
 * @param {Aggregate[]} aggregated from aggregateFindings(findings)
 */
export function diagnosticsOf(findings, aggregated) {
  const byKey = new Map(aggregated.map((a) => [`${a.id}|${a.severity}`, a]));
  const out = [];
  const emitted = new Set();
  for (const f of findings) {
    const key = `${f.id}|${f.severity}`;
    const agg = byKey.get(key);
    if (!agg) out.push(findingToDiagnostic(f));
    else if (!emitted.has(key)) {
      emitted.add(key);
      out.push(aggregateToDiagnostic(agg));
    }
  }
  return out;
}

/**
 * @typedef {object} ReportInput
 * @property {string} mapId
 * @property {'cheap'|'full'} level
 * @property {boolean} strict
 * @property {boolean} lint
 * @property {object} inputs padding, territory, minCorridor, ... (plain JSON)
 * @property {Finding[]} findings every finding, uncapped
 * @property {Finding[]} shown the findings listed in the report (after the per-check cap)
 * @property {Aggregate[]} [aggregated] the folded groups (aggregateFindings of the uncapped findings)
 * @property {string[]} checksRun
 * @property {Array<{ id: string, reason: string }>} checksSkipped
 * @property {object} [stats]
 */

/**
 * @param {ReportInput} input
 */
export function buildReport({ mapId, level, strict, lint, inputs, findings, shown, aggregated = [], checksRun, checksSkipped, stats }) {
  const summary = summarize(findings);
  return {
    schema: REPORT_SCHEMA,
    mapId,
    ok: summary.errors === 0,
    level,
    strict,
    lint,
    inputs,
    summary,
    checksRun: [...checksRun].sort(),
    checksSkipped: [...checksSkipped].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    ...(stats ? { stats } : {}),
    aggregated,
    findings: sortFindings(shown),
  };
}

/**
 * Short text form of a report: header, then ERRORS / WARNINGS / INFO sections (info limited to `maxInfo` lines),
 * then a RESULT line. ASCII only, deterministic.
 * @param {ReturnType<typeof buildReport>} report
 * @param {{ maxInfo?: number, maxPerSection?: number }} [opts]
 * @returns {string}
 */
export function formatReportText(report, { maxInfo = 10, maxPerSection = 60 } = {}) {
  const lines = [];
  const t = report.inputs?.territory;
  const terr = t ? `territory ${t.spec} (${(t.area / 1e6).toFixed(1)}M u^2)` : 'no territory';
  lines.push(`map-validation ${report.mapId}  level ${report.level}${report.strict ? ' strict' : ''}  padding ${report.inputs?.padding}  ${terr}  min-corridor ${report.inputs?.minCorridor}`);
  const skippedGroups = new Map();
  for (const s of report.checksSkipped) {
    const group = `${s.id.split('.')[0]}.*`;
    if (!skippedGroups.has(group)) skippedGroups.set(group, new Set());
    skippedGroups.get(group).add(s.reason);
  }
  const skipText = [...skippedGroups.entries()].map(([g, reasons]) => `${g}: ${[...reasons].join(', ')}`).join('; ');
  lines.push(`checks: ${report.checksRun.length} run, ${report.checksSkipped.length} skipped${skipText ? ` (${skipText})` : ''}`);

  const sections = [
    ['ERRORS', 'error', 'E', Infinity],
    ['WARNINGS', 'warn', 'W', Infinity],
    ['INFO', 'info', 'I', maxInfo],
  ];
  const items = reportItems(report);
  for (const [title, severity, , limit] of sections) {
    const total = report.summary[severity === 'error' ? 'errors' : severity === 'warn' ? 'warnings' : 'info'];
    if (total === 0) continue;
    lines.push(`${title} (${total})`);
    const mine = items.filter((it) => it.severity === severity);
    const cap = Math.min(limit, maxPerSection);
    for (const it of mine.slice(0, cap)) lines.push(it.line);
    if (mine.length > cap) lines.push(`  ... ${mine.length - cap} more ${severity} line(s) in the JSON report`);
  }
  const s = report.summary;
  lines.push(`RESULT: ${report.ok ? 'PASSED' : 'FAILED'}  ${s.errors} error(s), ${s.warnings} warning(s), ${s.info} info`);
  return lines.map(asciiSafe).join('\n');
}

const LETTER = { error: 'E', warn: 'W', info: 'I' };
const placeOf = (e) => (e.location ? `${e.location.x},${e.location.y}` : '?');

/**
 * What the report says, one entry per line of the text form: a finding, or ONE entry for an aggregated group at the place of its
 * first finding. Errors first, then warnings, then info (the order of `report.findings`).
 * @param {ReturnType<typeof buildReport>} report
 * @returns {Array<{ severity: Level, id: string, count: number, at: string, message: string, strict: boolean, line: string }>}
 */
export function reportItems(report) {
  const aggs = new Map((report.aggregated ?? []).map((a) => [`${a.id}|${a.severity}`, a]));
  const items = [];
  const emitted = new Set();
  for (const f of report.findings) {
    const key = `${f.id}|${f.severity}`;
    const agg = aggs.get(key);
    const letter = LETTER[f.severity];
    if (!agg) {
      items.push({ severity: f.severity, id: f.id, count: 1, at: placeOf(f), message: f.message, strict: f.strict === true, line: `  ${letter} ${f.id}${f.location ? ` (${placeOf(f)})` : ''}  ${f.message}${f.strict ? '  [strict]' : ''}` });
    } else if (!emitted.has(key)) {
      emitted.add(key);
      const also = agg.examples.length > 0 ? `  also at ${agg.examples.map(placeOf).join('; ')}` : '';
      items.push({ severity: f.severity, id: agg.id, count: agg.count, at: placeOf(agg.worst), message: agg.worst.message, strict: agg.strict === true, line: `  ${letter} ${agg.id} x${agg.count} (${placeOf(agg.worst)})  worst: ${agg.worst.message}${also}${agg.strict ? '  [strict]' : ''}` });
    }
  }
  return items;
}

/**
 * The small summary of a validation (the command's `summary`, about 2 KB at most): ok, the counts by level and by check, the
 * headline map numbers, and the first `top` lines of the report (errors first) with their coordinates. With it an agent never needs
 * the spilled out/last-result.json to answer "ok? how many errors? where are the first ones?".
 * @param {ReturnType<typeof buildReport>} report
 * @param {{ top?: number, messageChars?: number }} [opts]
 */
export function reportSummary(report, { top = 12, messageChars = 110 } = {}) {
  const items = reportItems(report);
  const byCheck = Object.entries(report.summary.byCheck).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10);
  const w = report.stats?.walkable;
  const cut = (m) => (m.length > messageChars ? `${m.slice(0, messageChars - 3)}...` : m);
  return {
    ok: report.ok,
    level: report.level,
    strict: report.strict,
    errors: report.summary.errors,
    warnings: report.summary.warnings,
    info: report.summary.info,
    checksRun: report.checksRun.length,
    checksSkipped: report.checksSkipped.length,
    byCheck: Object.fromEntries(byCheck),
    ...(w ? { walkablePct: w.pctOfTerritory, spawnRegionPct: w.spawnComponentAreaPct, components: w.components } : {}),
    top: items.slice(0, top).map((it) => ({ level: it.severity, id: it.id, ...(it.count > 1 ? { count: it.count } : {}), at: it.at, message: cut(it.message), ...(it.strict ? { strict: true } : {}) })),
    moreLines: Math.max(0, items.length - top),
  };
}

/**
 * Diff of two reports by fingerprint: what an edit fixed and what it introduced.
 * @param {{ findings: Finding[] }} before
 * @param {{ findings: Finding[] }} after
 * @returns {{ fixed: Finding[], introduced: Finding[], unchanged: number }}
 */
export function compareReports(before, after) {
  const was = new Map(before.findings.map((f) => [f.fingerprint, f]));
  const is = new Map(after.findings.map((f) => [f.fingerprint, f]));
  return {
    fixed: sortFindings([...was.entries()].filter(([k]) => !is.has(k)).map(([, f]) => f)),
    introduced: sortFindings([...is.entries()].filter(([k]) => !was.has(k)).map(([, f]) => f)),
    unchanged: [...is.keys()].filter((k) => was.has(k)).length,
  };
}
