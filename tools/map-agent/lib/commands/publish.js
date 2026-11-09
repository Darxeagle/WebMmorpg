import { publishMap } from '../compile/publish.js';
import { hasErrors } from '../kernel/diagnostics.js';
import { MAP_PARAM } from '../cli/params.js';
import { DEFAULT_TIMEOUT_SEC } from '../bake/ensureBake.js';
import { findingCounts, firstFindings } from '../cli/summary.js';

/** @type {import('./_registry.js').Command} */
export default {
  name: 'publish',
  summary: 'Compile again, bake the parchment look with Godot (every map is parchment), and write the map into the shared maps dir, behind guards (validation, base sha, live map, name lock).',
  params: {
    map: MAP_PARAM,
    force: { type: 'boolean', description: 'Publish even if validation reports errors.' },
    allowExisting: { type: 'boolean', description: 'Overwrite an existing <id>.json that this working copy did not write (a backup is made).' },
    allowLive: { type: 'boolean', description: 'Allow publishing a live map id (hearthfield); prints the C# location test command.' },
    allowRename: { type: 'boolean', description: 'Allow removing or renaming published zone/point names (update Sheet rows and tests that reference them).' },
    dryRun: { type: 'boolean', description: 'Evaluate every guard, write nothing to the shared directory, run no Godot (result.bake says whether a bake would be needed).' },
    skipBake: { type: 'boolean', description: 'Publish a map without a fresh bake: the client falls back to the live parchment draw until bake + publish (PUB-112). Needed on a machine without Godot.' },
    godot: { type: 'string', description: 'Godot executable for the bake (same search as the bake command: env MAP_AGENT_GODOT, env GODOT, the default install, PATH).' },
    timeoutSec: { type: 'integer', min: 10, max: 3600, default: DEFAULT_TIMEOUT_SEC, description: 'Kill Godot (and its child processes) after this many seconds.' },
  },
  mutates: true,
  async run(ctx, args) {
    const res = await publishMap(ctx, args);
    const r = res.result;
    const summary = {
      published: r.published === true,
      ...(r.dryRun ? { dryRun: true } : {}),
      ...(r.unchanged ? { unchanged: true } : {}),
      ...(r.refused ? { refused: r.refused } : {}),
      rev: r.rev,
      dir: r.dir,
      ...(Array.isArray(r.files) ? { filesWritten: r.files.filter((f) => f.written !== false).length, filesUnchanged: r.files.filter((f) => f.written === false).length } : {}),
      ...(r.bake ? { bake: { needed: r.bake.needed, state: r.bake.state, ...(r.bake.skipped ? { skipped: true } : {}), ...(r.bake.baked ? { baked: true } : {}), ...(r.bake.tiles !== undefined ? { tiles: r.bake.tiles } : {}) } } : {}),
      backedUp: Boolean(r.backupDir),
      removedNames: Array.isArray(r.removedNames) ? r.removedNames.length : 0,
      // two different counts, named as such: the validation gate's DIAGNOSTIC LINES (an aggregated group of 13 findings is ONE line) and the true FINDING counts of the whole publish
      validation: r.validation ? { ran: r.validation.ran, errorLines: r.validation.errors, warningLines: r.validation.warnings } : null,
      findings: findingCounts(res.diagnostics),
      first: firstFindings(res.diagnostics, 5),
    };
    return { ok: !hasErrors(res.diagnostics), result: res.result, summary, diagnostics: res.diagnostics, artifacts: res.artifacts };
  },
};
