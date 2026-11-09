import fs from 'node:fs';
import { compileWorking } from '../compile/compileWorking.js';
import { decorFileForContext } from '../decor/registry.js';
import { AgentError } from '../kernel/errors.js';
import { diag, hasErrors } from '../kernel/diagnostics.js';
import { findingCounts } from '../cli/summary.js';
import { MAP_PARAM } from '../cli/params.js';
import { BAKED_LOOKS, clientLook as lookOf, lookBakeVersion } from '../bake/hash.js';
import { bakeState } from '../bake/state.js';
import { GODOT_DEFAULT_EXE } from '../bake/godot.js';
import { ensureBake, DEFAULT_TIMEOUT_SEC } from '../bake/ensureBake.js';

// A map without a `look` is parchment (kernel/look.js effectiveLook), so only an unknown look name (or a client file that is not a JSON object) is not baked.
function refuseNotBaked(look) {
  return new AgentError('BAK-004', look === '' ? 'the compiled client file is not a JSON object, so there is nothing to bake' : `the compiled look "${look}" is not a baked look (baked: ${BAKED_LOOKS.join(', ')})`, {
    where: { kind: 'map' },
    hint: `set the map's look to ${BAKED_LOOKS.map((id) => `"${id}"`).join(' or ')}, or remove it with look.set "" (a map without a look is parchment), compile, then bake`,
  });
}

/** The state fields every result carries. */
function stateFields(s) {
  return { state: s.state, expectedHash: s.expectedHash, manifestHash: s.manifestHash, lookBakeVersion: s.expectedVersion, manifestVersion: s.version, tiles: s.tiles, bytes: s.bytes, bakedAt: s.bakedAt, ...(s.reason ? { reason: s.reason } : {}) };
}

/** True when the published client file is exactly this text (otherwise the bake is of an unpublished state). */
function publishedClientMatches(ctx, clientText) {
  try {
    return fs.readFileSync(ctx.sharedPaths.client, 'utf8') === clientText;
  } catch {
    return false;
  }
}

/** `--check`: the state of the bake against the compiled client file. Compiles nothing, runs no Godot. */
function check(ctx) {
  const paths = ctx.paths;
  let clientText = null;
  try {
    clientText = fs.readFileSync(paths.client, 'utf8');
  } catch {
    /* never compiled */
  }
  const compiled = ctx.doc.meta.compiled ?? null;
  const compile = compiled ? (compiled.hash === ctx.doc.hash ? 'fresh' : 'stale') : 'never';
  const diagnostics = [];
  if (clientText === null) {
    diagnostics.push(diag('BAK-104', 'the map was never compiled, so there is no client file to compare a bake with', { where: { kind: 'file', name: `${ctx.map}.client.json` }, hint: `run compile ${ctx.map}, then bake ${ctx.map}` }));
    const result = { check: true, state: 'missing', compile, expectedVersion: lookBakeVersion(), bakeDir: paths.bake };
    return { ok: false, summary: { state: 'missing', compile }, result, diagnostics };
  }
  const look = lookOf(clientText);
  const s = bakeState(clientText, paths.bakeManifest);
  if (compile === 'stale') diagnostics.push(diag('BAK-104', 'the map changed since the last compile: this state compares the bake with the OLD compiled client file', { where: { kind: 'file', name: `${ctx.map}.client.json` }, hint: `run compile ${ctx.map} first` }));
  if (!BAKED_LOOKS.includes(look)) diagnostics.push(diag('BAK-004', look === '' ? 'the compiled client file is not a JSON object: nothing to bake' : `the compiled look "${look}" is not a baked look`, { level: 'warn' }));
  else if (s.state !== 'fresh') diagnostics.push(diag('BAK-104', `the bake is ${s.state}${s.reason ? ` (${s.reason})` : ''}`, { where: { kind: 'file', name: `${ctx.map}.bake.json` }, hint: `run bake ${ctx.map}` }));
  const result = { check: true, look, compile, bakeDir: paths.bake, ...stateFields(s) };
  // a map whose look is not baked has no bake to be fresh: it is not a failure of --check
  const ok = !BAKED_LOOKS.includes(look) || s.state === 'fresh';
  return { ok, summary: { look, state: s.state, compile, tiles: s.tiles }, result, diagnostics };
}

/** @type {import('./_registry.js').Command} */
export default {
  name: 'bake',
  summary: 'Bake the parchment look\'s tile pyramid of the compiled map with Godot into work/<map>/out/<map>.bake/ (a real window opens, 15-60 s per map).',
  params: {
    map: MAP_PARAM,
    check: { type: 'boolean', description: 'Only report whether the bake is fresh, stale, missing or unreadable against the compiled client file; compiles nothing, runs no Godot, exit 1 unless fresh.' },
    force: { type: 'boolean', description: 'Bake again even when the bake is fresh.' },
    godot: { type: 'string', description: `Godot executable (default: env MAP_AGENT_GODOT, env GODOT, ${GODOT_DEFAULT_EXE}, godot on PATH).` },
    timeoutSec: { type: 'integer', min: 10, max: 3600, default: DEFAULT_TIMEOUT_SEC, description: 'Kill Godot (and its child processes) after this many seconds.' },
  },
  mutates: (args) => !args.check,
  async run(ctx, args) {
    if (args.check) return check(ctx);

    const paths = ctx.paths;
    const diagnostics = [];
    // compile (idempotent: an unchanged map rewrites nothing) and take the client text the bake is made from
    const compiled = compileWorking({ doc: ctx.doc, territory: ctx.territory, now: ctx.now, decorRegistry: decorFileForContext(ctx) });
    diagnostics.push(...compiled.diagnostics);
    const clientText = compiled.clientText;
    const look = lookOf(clientText);
    if (!BAKED_LOOKS.includes(look)) throw refuseNotBaked(look);

    const base = { look, bakeDir: paths.bake, manifest: paths.bakeManifest, client: paths.client };
    const res = await ensureBake(ctx, { clientText, force: args.force, godot: args.godot, timeoutSec: args.timeoutSec ?? DEFAULT_TIMEOUT_SEC }, diagnostics);
    if (!res.ok) {
      return {
        ok: false,
        summary: { state: res.after.state, baked: false, seconds: res.seconds, findings: findingCounts(diagnostics) },
        result: { ...base, baked: false, seconds: res.seconds, godot: res.found, exitCode: res.run.code, timedOut: res.run.timedOut, ...stateFields(res.after), log: res.logs.slice(-60) },
        diagnostics,
      };
    }
    if (!res.baked) {
      return { summary: { state: 'fresh', baked: false, tiles: res.before.tiles, bytes: res.before.bytes }, result: { ...base, baked: false, ...stateFields(res.before) }, diagnostics };
    }
    const after = res.after;
    if (!publishedClientMatches(ctx, clientText)) {
      diagnostics.push(diag('BAK-103', 'this bake is made from the compiled work copy, which differs from the published client file (or none is published yet)', { hint: `publish ${ctx.map} to ship the client file with its bake` }));
    }
    return {
      ok: !hasErrors(diagnostics),
      summary: { state: 'fresh', baked: true, tiles: after.tiles, bytes: after.bytes, seconds: res.seconds, findings: findingCounts(diagnostics) },
      result: { ...base, baked: true, seconds: res.seconds, godot: res.found, exitCode: res.run.code, ...stateFields(after), log: res.logs.slice(-60) },
      diagnostics,
      artifacts: [{ kind: 'bake', path: paths.bake, bytes: after.bytes, description: `${after.tiles} webp tiles + ${ctx.map}.bake.json` }],
    };
  },
};
