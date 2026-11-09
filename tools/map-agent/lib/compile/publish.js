// Publish: the only way anything reaches shared/maps/<id>/ (the server auto-loads every
// shared/maps/**/*.server.geojson, so a careless write makes a half-finished map teleportable).
//
// Order of work:
//   1. compile (re-run here, never copies stale outputs)                         -> PUB-001 on failure
//   2. validation gate: if a command named `validate` exists, run it             -> PUB-002 / PUB-105 / PUB-101
//   3. guards, ALL evaluated so the agent sees every problem at once:
//        (b) existing target map file must be the one our previous publish wrote -> PUB-003 / PUB-106
//        (c) live map ids (hearthfield) need --allow-live                    -> PUB-004 / PUB-107
//        (d) name lock: published zone/point names must still exist              -> PUB-005 / PUB-108 / PUB-110
//   4. (dry run stops here; it reports `bake: { needed, state }` and runs no Godot)
//   4b. bake: when the compiled client has a baked look (BAKED_LOOKS) and no --skip-bake, make out/<id>.bake/ fresh with the SAME code as the `bake`
//      command (ensureBake; a fresh bake needs no Godot). Godot missing / failing / a manifest that does not match = PUB-006, the shared dir untouched.
//      --skip-bake publishes without it (PUB-112); a map that is no longer a baked look leaves an old shared bake alone (PUB-113).
//   5. render: if a command named `preview` exists, ask it for the final PNG      -> PUB-103 / PUB-102
//   6. back up every file about to be overwritten into work/<id>/backups/<timestamp>/   -> PUB-104
//      (a file that is byte-identical to the published one is skipped: no backup, no rewrite; all identical, bake included = PUB-111)
//      (the bake is never backed up: it is regenerable and megabytes)
//   7. write territory, map, client, server geojson, render (atomic, server geojson second to last), then the bake (tiles first, manifest last)
//   8. record meta.published = { sha256, rev, at, ..., bake: { inputHash } } and journal the publish; check that the shared bake is fresh against the shared
//      client file just written                                                      -> PUB-007
//
// Feature detection contract with the other tracks (see CONTRACTS.md):
//   validate: ctx.invoke('validate', { map })           expects Envelope-like { ok, diagnostics[] }
//   preview:  ctx.invoke('preview', { map, out })       must write the PNG at the absolute path `out`

import fs from 'node:fs';
import path from 'node:path';
import { AgentError } from '../kernel/errors.js';
import { diag, errorToDiagnostic, asciiSafe } from '../kernel/diagnostics.js';
import { sha256Hex } from '../kernel/hash.js';
import { nameLockKeys } from '../kernel/contract.js';
import * as fsx from '../kernel/fsStore.js';
import { LIVE_MAP_IDS } from '../doc/paths.js';
import { compileWorking } from './compileWorking.js';
import { decorFileForContext } from '../decor/registry.js';
import { ensureBake, DEFAULT_TIMEOUT_SEC as BAKE_TIMEOUT_SEC } from '../bake/ensureBake.js';
import { bakeState } from '../bake/state.js';
import { bakeNeeded, copyBake, sharedBakeUnchanged } from '../bake/sharedBake.js';

const MAX_LISTED_NAMES = 20;
const MAX_VALIDATION_DIAGNOSTICS = 100;
export const LOCATION_TESTS_COMMAND = 'dotnet test tests/WebRpg.Tests.csproj --filter "Category=Location"';

function timestamp(date) {
  return date.toISOString().replace(/[-:.]/g, '');
}

function listNames(names) {
  const shown = names.slice(0, MAX_LISTED_NAMES).join(', ');
  return names.length > MAX_LISTED_NAMES ? `${shown}, ... (${names.length} total)` : shown;
}

/**
 * @typedef {object} PublishOptions
 * @property {boolean} [force] publish even when validation reports errors
 * @property {boolean} [allowExisting] overwrite a target map file this working copy did not write
 * @property {boolean} [allowLive] allow publishing a live map id (hearthfield)
 * @property {boolean} [allowRename] allow removing/renaming published zone/point names
 * @property {boolean} [dryRun] evaluate everything, write nothing to the shared directory
 * @property {boolean} [skipBake] publish a baked-look map without a fresh bake (PUB-112)
 * @property {string} [godot] Godot executable for the bake (default: the `bake` command's search)
 * @property {number} [timeoutSec] kill Godot after this many seconds
 */

/**
 * @param {import('../cli/context.js').CommandContext} ctx
 * @param {PublishOptions} [opts]
 * @returns {Promise<{ published: boolean, result: object, diagnostics: import('../kernel/diagnostics.js').Diagnostic[], artifacts: import('../commands/_registry.js').Artifact[] }>}
 */
export async function publishMap(ctx, { force = false, allowExisting = false, allowLive = false, allowRename = false, dryRun = false, skipBake = false, godot, timeoutSec = BAKE_TIMEOUT_SEC } = {}) {
  const doc = ctx.doc;
  const territory = ctx.territory;
  const files = ctx.sharedPaths;
  const diagnostics = [];
  const refusals = [];

  // 1. compile ------------------------------------------------------------------------------------
  let compiled;
  try {
    compiled = compileWorking({ doc, territory, now: ctx.now, decorRegistry: decorFileForContext(ctx) });
  } catch (err) {
    if (!(err instanceof AgentError)) throw err;
    throw new AgentError('PUB-001', `compile failed, nothing published: ${err.message}`, { where: err.where, hint: err.hint, diagnostics: [errorToDiagnostic(err)] });
  }
  diagnostics.push(...compiled.diagnostics);

  // 2. validation gate ----------------------------------------------------------------------------
  const validation = { ran: false, ok: null, errors: 0, warnings: 0 };
  if (ctx.has('validate')) {
    const env = await ctx.invoke('validate', { map: ctx.map });
    const list = Array.isArray(env.diagnostics) ? env.diagnostics : [];
    const errorCount = list.filter((d) => d.level === 'error').length;
    validation.ran = true;
    validation.errors = errorCount;
    validation.warnings = list.filter((d) => d.level === 'warn').length;
    validation.ok = env.ok !== false && errorCount === 0;
    // errors the user chose to override must not fail the publish: they are passed on as warnings
    const passedOn = force ? list.map((d) => (d.level === 'error' ? { ...d, level: 'warn', hint: `validation error ignored because of --force${d.hint ? `; ${d.hint}` : ''}` } : d)) : list;
    diagnostics.push(...passedOn.slice(0, MAX_VALIDATION_DIAGNOSTICS));
    if (!validation.ok) {
      const n = Math.max(errorCount, 1);
      if (force) diagnostics.push(diag('PUB-105', `publishing despite ${n} validation error(s) because of --force`));
      else refusals.push(diag('PUB-002', `validation reported ${n} error(s); fix them or use --force to publish anyway`, { hint: 'run: validate <map> to see them' }));
    }
  } else {
    diagnostics.push(diag('PUB-101', 'no validate command is available yet; the validation gate was skipped'));
  }

  // 3. guards -------------------------------------------------------------------------------------
  const mapText = doc.text;
  const targetBytes = fsx.readBytesIfExists(files.map);
  const published = doc.meta.published;
  let previousSha = null;
  if (targetBytes !== null) {
    previousSha = sha256Hex(targetBytes);
    if (previousSha !== (published && published.sha256)) {
      const why = published ? 'it was changed (e.g. saved by the map editor) after the previous publish of this working copy' : 'this working copy has never published it';
      if (allowExisting) diagnostics.push(diag('PUB-106', `overwriting the existing ${path.basename(files.map)} (${why}) because of --allow-existing`, { where: { kind: 'file', name: path.basename(files.map) } }));
      else refusals.push(diag('PUB-003', `${path.basename(files.map)} already exists and ${why}`, { where: { kind: 'file', name: path.basename(files.map) }, hint: 'a backup is made before overwriting; pass --allow-existing to adopt and overwrite it' }));
    }
  }

  if (LIVE_MAP_IDS.includes(ctx.map)) {
    if (allowLive) {
      diagnostics.push(diag('PUB-107', `published the live map "${ctx.map}": run the C# location tests now: ${LOCATION_TESTS_COMMAND}`));
    } else {
      refusals.push(diag('PUB-004', `"${ctx.map}" is a live map (real players, C# location tests and Sheet rows reference its names)`, { hint: `pass --allow-live, then run: ${LOCATION_TESTS_COMMAND}` }));
    }
  }

  let removedNames = [];
  if (targetBytes !== null) {
    let oldNames = null;
    try {
      oldNames = nameLockKeys(fsx.parseJsonText(targetBytes.toString('utf8')));
    } catch {
      diagnostics.push(diag('PUB-110', `the published ${path.basename(files.map)} is unreadable, so the name lock was skipped`, { where: { kind: 'file', name: path.basename(files.map) } }));
    }
    if (oldNames) {
      const newNames = nameLockKeys(doc.model);
      removedNames = [...oldNames].filter((n) => !newNames.has(n)).sort();
      if (removedNames.length > 0) {
        const message = `published names would be removed or renamed: ${listNames(removedNames)}`;
        if (allowRename) diagnostics.push(diag('PUB-108', `${message} (allowed by --allow-rename); update the Google Sheet rows and tests that reference them`));
        else refusals.push(diag('PUB-005', message, { where: { kind: 'map', name: removedNames[0] }, hint: 'zone/point names are contract names: update the Google Sheet rows and tests that reference them, then pass --allow-rename (or restore the names)' }));
      }
    }
  }

  // the bake: needed when the compiled client has a baked look; --skip-bake publishes without it
  const bakeLook = bakeNeeded(compiled.clientText);
  const bakeActive = bakeLook && !skipBake;
  if (bakeLook && skipBake) {
    diagnostics.push(diag('PUB-112', 'publishing without a fresh bake (--skip-bake): the client falls back to the live look until bake + publish; test_map_bake fails until the committed bake is fresh', { where: { kind: 'file', name: path.basename(files.bakeManifest) }, hint: `run: bake ${ctx.map}, then publish ${ctx.map}` }));
  } else if (!bakeLook && fs.existsSync(files.bakeManifest)) {
    diagnostics.push(diag('PUB-113', `${ctx.map} is no longer a baked look, but ${path.basename(files.bake)}/ is still in the shared directory; it was left alone`, { where: { kind: 'file', name: path.basename(files.bake) }, hint: 'delete that folder by hand when it is not wanted' }));
  }
  const bakeInfo = bakeLook ? { needed: bakeActive, skipped: skipBake, state: bakeState(compiled.clientText, ctx.paths.bakeManifest).state, sharedState: bakeState(compiled.clientText, files.bakeManifest).state } : null;

  const base = { rev: doc.rev, hash: doc.hash, validation, removedNames, dir: files.dir };
  if (refusals.length > 0) {
    return { published: false, result: { ...base, published: false, refused: refusals.map((d) => d.code) }, diagnostics: [...refusals, ...diagnostics], artifacts: [] };
  }
  if (dryRun) {
    diagnostics.push(diag('PUB-109', 'dry run: all guards passed, nothing was written to the shared directory'));
    const wouldWrite = [files.territory, files.map, files.client, files.server, files.render].map((p) => path.basename(p));
    if (bakeActive) wouldWrite.push(`${path.basename(files.bake)}/${path.basename(files.bakeManifest)}`);
    return { published: false, result: { ...base, published: false, dryRun: true, wouldWrite, ...(bakeInfo ? { bake: { ...bakeInfo, wouldRunGodot: bakeActive && bakeInfo.state !== 'fresh' } } : {}) }, diagnostics, artifacts: [] };
  }

  // 4b. bake ----------------------------------------------------------------------------------------
  // Slow and fallible, so it happens before the first byte reaches the shared dir.
  let bakeRun = null;
  if (bakeActive) {
    const bakeDiagnostics = [];
    try {
      bakeRun = await ensureBake(ctx, { clientText: compiled.clientText, godot, timeoutSec }, bakeDiagnostics);
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      throw new AgentError('PUB-006', `bake failed, nothing published: ${err.message}`, { where: err.where, hint: err.hint, diagnostics: [errorToDiagnostic(err)] });
    }
    if (!bakeRun.ok) {
      const errors = bakeDiagnostics.filter((d) => d.level === 'error');
      throw new AgentError('PUB-006', `bake failed, nothing published: ${errors.map((d) => `${d.code} ${d.message}`).join(' / ')}`, { where: errors[0]?.where, hint: errors[0]?.hint, diagnostics: bakeDiagnostics });
    }
    diagnostics.push(...bakeDiagnostics);
  }

  // 5. render -------------------------------------------------------------------------------------
  let renderBytes = null;
  if (ctx.has('preview')) {
    const out = path.join(ctx.paths.preview, 'publish.render.png');
    const env = await ctx.invoke('preview', { map: ctx.map, out });
    renderBytes = env.ok ? fsx.readBytesIfExists(out) : null;
    if (renderBytes === null) {
      const why = (env.diagnostics ?? []).find((d) => d.level === 'error');
      diagnostics.push(diag('PUB-103', `the preview command did not produce a render${why ? `: ${asciiSafe(why.message)}` : ''}; publishing without ${path.basename(files.render)}`));
    }
  } else {
    diagnostics.push(diag('PUB-102', `no preview command is available yet; ${path.basename(files.render)} was not written`));
  }

  // 6. backups ------------------------------------------------------------------------------------
  const targets = [
    { name: path.basename(files.territory), path: files.territory, kind: 'territory', data: territory.serialize() },
    { name: path.basename(files.map), path: files.map, kind: 'map', data: mapText },
    { name: path.basename(files.client), path: files.client, kind: 'client-json', data: compiled.clientText },
    { name: path.basename(files.server), path: files.server, kind: 'server-geojson', data: compiled.serverText },
    ...(renderBytes ? [{ name: path.basename(files.render), path: files.render, kind: 'png', data: renderBytes }] : []),
  ];
  // a file that is already byte-identical in the shared dir is neither backed up nor rewritten: publishing twice is a no-op
  for (const t of targets) {
    const current = fsx.readBytesIfExists(t.path);
    t.unchanged = current !== null && Buffer.compare(current, Buffer.from(t.data)) === 0;
  }
  const changing = targets.filter((t) => !t.unchanged);
  const bakeUnchanged = bakeActive ? sharedBakeUnchanged(ctx.paths, files, compiled.clientText) : true;
  const existing = changing.filter((t) => fsx.fileExists(t.path));
  let backupDir = null;
  if (existing.length > 0) {
    const stamp = timestamp(ctx.now());
    backupDir = path.join(ctx.paths.backups, stamp);
    for (let n = 1; fsx.fileExists(backupDir); n++) backupDir = path.join(ctx.paths.backups, `${stamp}-${n}`);
    for (const t of existing) fsx.copyFileAtomic(t.path, path.join(backupDir, t.name));
    diagnostics.push(diag('PUB-104', `backed up ${existing.length} existing file(s) to ${backupDir}`, { where: { kind: 'file', name: path.basename(backupDir) } }));
  }

  // 7. write --------------------------------------------------------------------------------------
  if (changing.length > 0 || !bakeUnchanged) fsx.ensureDir(files.dir);
  const written = [];
  for (const t of targets) {
    if (!t.unchanged) fsx.writeFileAtomic(t.path, t.data);
    const bytes = typeof t.data === 'string' ? Buffer.byteLength(t.data) : t.data.length;
    written.push({ kind: t.kind, name: t.name, path: t.path, bytes, sha256: sha256Hex(t.data), written: !t.unchanged });
  }
  // the bake goes last: tiles, then the manifest (see lib/bake/sharedBake.js)
  let bakeCopy = null;
  if (bakeActive) {
    if (!bakeUnchanged) {
      bakeCopy = copyBake(ctx.paths, files);
      diagnostics.push(diag('PUB-114', `copied the bake to ${files.bake}: ${bakeCopy.written.length} file(s) written, ${bakeCopy.unchanged} identical, ${bakeCopy.removed.length} orphan file(s) removed`, { where: { kind: 'file', name: path.basename(files.bake) } }));
    }
    const manifestBytes = fs.readFileSync(files.bakeManifest);
    written.push({ kind: 'bake-manifest', name: `${path.basename(files.bake)}/${path.basename(files.bakeManifest)}`, path: files.bakeManifest, bytes: manifestBytes.length, sha256: sha256Hex(manifestBytes), written: !bakeUnchanged });
  }
  if (changing.length === 0 && bakeUnchanged) {
    diagnostics.push(diag('PUB-111', 'nothing changed: every file is identical to what is already published, so nothing was rewritten and no backup was made', { where: { kind: 'file', name: path.basename(files.map) } }));
  }

  // 8. record -------------------------------------------------------------------------------------
  // (an unchanged publish keeps the record it has, unless the files are ours now and the record does not say so: --allow-existing adopting identical files)
  const mapFile = written.find((w) => w.kind === 'map');
  let record = { sha256: mapFile.sha256, rev: doc.rev, at: ctx.now().toISOString(), dir: files.dir, files: Object.fromEntries(written.map((w) => [w.name, w.sha256])), ...(bakeActive ? { bake: { inputHash: bakeRun.after.manifestHash } } : {}) };
  const sameBake = !bakeActive || published?.bake?.inputHash === record.bake.inputHash;
  if (changing.length === 0 && bakeUnchanged && sameBake && published && published.sha256 === mapFile.sha256) record = published;
  else {
    doc.setMeta({ published: record });
    doc.journalEvent('publish', `publish to ${files.dir}`, { sha256: record.sha256 });
  }

  // the final consistency check: what is in the shared dir now must be a client file with its own fresh bake
  let finalShared = null;
  if (bakeActive) {
    const shared = bakeState(fs.readFileSync(files.client, 'utf8'), files.bakeManifest);
    finalShared = shared.state;
    if (shared.state !== 'fresh') {
      diagnostics.push(diag('PUB-007', `the published bake is ${shared.state}${shared.reason ? ` (${shared.reason})` : ''} against the published client file`, { where: { kind: 'file', name: path.basename(files.bakeManifest) }, hint: `run: bake ${ctx.map} --force, then publish ${ctx.map}` }));
    }
  }

  const bakeResult = bakeInfo ? { ...bakeInfo, ...(bakeActive ? { state: bakeRun.after.state, sharedState: finalShared } : {}), baked: bakeRun ? bakeRun.baked : false, ...(bakeActive ? { tiles: bakeRun.after.tiles, bytes: bakeRun.after.bytes, dir: files.bake, copied: !bakeUnchanged, ...(bakeCopy ? { filesWritten: bakeCopy.written.length, filesIdentical: bakeCopy.unchanged, orphansRemoved: bakeCopy.removed.length } : {}) } : {}) } : null;

  return {
    published: true,
    result: { ...base, published: true, unchanged: changing.length === 0 && bakeUnchanged, dir: files.dir, ...(bakeResult ? { bake: bakeResult } : {}), files: written.map(({ kind, name, bytes, sha256, written: wrote }) => ({ kind, name, bytes, sha256, written: wrote })), backupDir, previousSha256: previousSha, record },
    diagnostics,
    artifacts: written.map(({ kind, path: p, bytes, sha256 }) => ({ kind, path: p, bytes, sha256 })),
  };
}

