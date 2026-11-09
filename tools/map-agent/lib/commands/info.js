import fs from 'node:fs';
import { bakeState } from '../bake/state.js';
import { diag, errorToDiagnostic } from '../kernel/diagnostics.js';
import { fileExists } from '../kernel/fsStore.js';
import { MAP_PARAM } from '../cli/params.js';
import { countShapes } from '../doc/shapes.js';
import { decorFileForContext, registryForModel, registryKey } from '../decor/registry.js';

/**
 * The bake of the compiled client file in out/: `none` (no manifest), `fresh`, `stale` (baked from other inputs) or `unreadable`; a map that was never compiled has none.
 * (The baked tile files are only listed in the manifest here, `bake --check` is the same test.)
 */
function bakeStatus(ctx) {
  let clientText;
  try {
    clientText = fs.readFileSync(ctx.paths.client, 'utf8');
  } catch {
    return { state: 'none' };
  }
  let s;
  try {
    s = bakeState(clientText, ctx.paths.bakeManifest);
  } catch {
    return { state: 'none' }; // LOOK_BAKE_VERSION unreadable: `bake` reports it (BAK-005)
  }
  return s.state === 'missing' ? { state: 'none' } : { state: s.state, tiles: s.tiles, bytes: s.bytes, bakedAt: s.bakedAt, ...(s.reason ? { reason: s.reason } : {}) };
}

/** Commands whose presence other commands feature-detect; reported so an agent knows what it can call. */
const OPTIONAL_COMMANDS = ['apply', 'validate', 'query', 'preview'];

/** @type {import('./_registry.js').Command} */
export default {
  name: 'info',
  summary: 'Show the state of a map working copy: revision, territory, counts, compile/publish status.',
  params: { map: MAP_PARAM },
  mutates: false,
  async run(ctx) {
    const doc = ctx.doc;
    const model = doc.model;
    const diagnostics = [];

    const { territory, error: territoryError } = ctx.tryTerritory();
    if (territoryError) diagnostics.push({ ...errorToDiagnostic(territoryError), level: 'warn' });
    if (doc.externalEdit) {
      diagnostics.push(diag('DOC-101', 'map.json differs from the last journaled state (edited outside the tool, or an interrupted write); the next commit records it, undo discards it', { where: { kind: 'file', name: 'map.json' } }));
    }

    const compiled = doc.meta.compiled ?? null;
    // (a map with decor was compiled against a decor registry: the compile is stale when the registry has changed what the bake reads since, see registryKey)
    const decorNow = registryKey(registryForModel(model, decorFileForContext(ctx)).registry);
    const compiledFresh = compiled ? compiled.hash === doc.hash && territory !== null && compiled.fingerprint === territory.fingerprint && (compiled.decorRegistryKey ?? '') === decorNow : false;
    const counts = (({ rects, polygons, ...rest }) => ({ obstacleRects: rects, obstaclePolygons: polygons, ...rest }))(countShapes(model));
    const bake = bakeStatus(ctx);
    return {
      summary: {
        map: ctx.map,
        name: model.name,
        rev: doc.rev,
        counts,
        territory: territory ? (({ spec, area }) => ({ spec, area }))(territory.describe()) : null,
        compile: compiled ? (compiledFresh ? 'fresh' : 'stale') : 'never',
        bake: bake.state,
        published: doc.meta.published ? { rev: doc.meta.published.rev, at: doc.meta.published.at } : null,
        canUndo: doc.canUndo,
        canRedo: doc.canRedo,
        externalEdit: doc.externalEdit,
      },
      result: {
        map: ctx.map,
        name: model.name,
        mapId: model.mapId,
        dir: ctx.dir,
        rev: doc.rev,
        hash: doc.hash,
        navMeshPadding: model.navMeshPadding,
        counts,
        extraTopLevelKeys: Object.keys(doc.extras),
        territory: territory ? territory.describe() : null,
        history: { canUndo: doc.canUndo, canRedo: doc.canRedo, steps: doc.meta.timeline.length, cursor: doc.meta.cursor },
        compiled: compiled ? { ...compiled, fresh: compiledFresh } : null,
        bake,
        published: doc.meta.published ?? null,
        shared: { dir: ctx.sharedPaths.dir, mapFileExists: fileExists(ctx.sharedPaths.map) },
        commands: { available: ctx.registry.names(), optional: Object.fromEntries(OPTIONAL_COMMANDS.map((c) => [c, ctx.has(c)])) },
        paths: ctx.paths,
      },
      diagnostics,
    };
  },
};
