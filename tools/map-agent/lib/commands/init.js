import { MapModel } from '../bridge/editorBridge.js';
import { MapDocument } from '../doc/MapDocument.js';
import { AgentError } from '../kernel/errors.js';
import { diag } from '../kernel/diagnostics.js';
import { fileExists, readTextIfExists, copyFileAtomic } from '../kernel/fsStore.js';
import { parseMapText } from '../doc/serialize.js';
import { Territory } from '../territory/Territory.js';
import { MAP_PARAM } from '../cli/params.js';

function titleCase(id) {
  return id.split(/[_-]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || id;
}

/**
 * `init <map> --from-published`: the work copy of a map whose published files are tracked but whose work dir is gone. The map file is read through the same parser as
 * every work copy (so a broken published file is DOC-004 and nothing is created), the territory through Territory.load (TERR-004 / TERR-005), and the copy starts like any
 * `init`: revision 1, a history snapshot of the published state (so the first batch applied on top of it can be undone), a journal line.
 */
function initFromPublished(ctx, args) {
  if (args.territory !== undefined || args.name !== undefined) {
    throw new AgentError('CLI-002', `${args.territory !== undefined ? 'territory' : 'name'}: not allowed with --from-published (the published map and territory are used as they are)`, { where: { kind: 'param', name: args.territory !== undefined ? 'territory' : 'name' }, hint: 'init <map> --from-published' });
  }
  const published = ctx.sharedPaths;
  const mapText = readTextIfExists(published.map);
  if (mapText === null) {
    throw new AgentError('CLI-002', `map "${ctx.map}" is not published: ${published.map} does not exist`, { where: { kind: 'param', name: 'map' }, hint: '"list" shows the published maps; --shared <dir> (or MAP_AGENT_SHARED) picks another shared maps directory' });
  }
  const { model, extras } = parseMapText(mapText, { source: `${ctx.map}.json` });
  if (model.mapId !== ctx.map) {
    throw new AgentError('DOC-004', `${ctx.map}.json holds the map "${model.mapId}", not "${ctx.map}"`, { where: { kind: 'file', name: `${ctx.map}.json` }, hint: 'the published file belongs to another map id' });
  }
  const territory = Territory.load(published.territory);
  const doc = MapDocument.create(ctx.dir, { model, extras, label: 'init from published', now: ctx.now });
  copyFileAtomic(published.territory, ctx.paths.territory); // the published bytes, not a re-serialisation
  doc.journalEvent('territory', `territory ${territory.spec} (from the published map)`, { spec: territory.spec, fingerprint: territory.fingerprint });
  ctx.adopt({ doc, territory });
  return {
    result: {
      map: ctx.map,
      name: model.name,
      dir: ctx.dir,
      rev: doc.rev,
      hash: doc.hash,
      navMeshPadding: model.navMeshPadding,
      territory: territory.describe(),
      fromPublished: { map: published.map, territory: published.territory, identical: doc.text === mapText },
    },
    diagnostics: [diag('DOC-102', `${published.map} is the published map this working copy was made from: publish will refuse to overwrite it unless it was written by this working copy`, { where: { kind: 'file', name: `${ctx.map}.json` }, hint: 'publish this working copy with --allow-existing (a backup is made)' })],
    artifacts: [
      { kind: 'map', path: ctx.paths.map },
      { kind: 'territory', path: ctx.paths.territory },
    ],
  };
}

/** @type {import('./_registry.js').Command} */
export default {
  name: 'init',
  summary: 'Create a new map working copy with an explicit territory (rect / blob / polygon), or recreate one from the published map (--from-published).',
  params: {
    map: MAP_PARAM,
    territory: {
      type: 'string',
      description: 'Territory spec: rect:WxH[@cx,cy] | blob:WxH:seed=N[@cx,cy] | polygon:<file of points>. Example: rect:4000x4000. Required, except with --from-published.',
    },
    fromPublished: {
      type: 'boolean',
      description: 'Recreate the working copy from the published files <shared>/<map>/<map>.json and <map>.territory.json (the tracked source of a map whose work copy is gone). Needs no --territory; --name and --padding come from the file. Publishing from it needs --allow-existing.',
    },
    name: { type: 'string', maxLength: 100, description: 'Display name of the map (default: the id in Title Case).' },
    padding: {
      type: 'integer',
      min: 0,
      max: 200,
      default: 10,
      description: 'navMeshPadding = the actor radius in world units. 10 matches every shipped map (the editor MapModel default of 24 is a trap).',
    },
  },
  mutates: true,
  createsMap: true,
  async run(ctx, args) {
    if (MapDocument.exists(ctx.dir)) {
      throw new AgentError('DOC-003', `a working copy for "${ctx.map}" already exists in ${ctx.dir}`, { where: { kind: 'map', name: ctx.map }, hint: 'pick another map id, or delete that directory if it is disposable' });
    }
    if (args.fromPublished) return initFromPublished(ctx, args);
    if (args.territory === undefined) {
      throw new AgentError('CLI-002', 'territory: required (or recreate the work copy from the published map with --from-published)', { where: { kind: 'param', name: 'territory' }, hint: 'init <map> --territory rect:4000x4000   or   init <map> --from-published' });
    }
    const territory = Territory.fromSpec(args.territory, { cwd: ctx.cwd });

    const model = new MapModel();
    model.mapId = ctx.map;
    model.name = args.name ?? titleCase(ctx.map);
    model.navMeshPadding = args.padding;
    const doc = MapDocument.create(ctx.dir, { model, now: ctx.now });
    territory.save(ctx.paths.territory);
    doc.journalEvent('territory', `territory ${territory.spec}`, { spec: territory.spec, fingerprint: territory.fingerprint });
    ctx.adopt({ doc, territory });

    const diagnostics = [];
    if (fileExists(ctx.sharedPaths.map)) {
      diagnostics.push(diag('DOC-102', `${ctx.sharedPaths.map} already exists: publish will refuse to overwrite it unless it was written by this working copy`, { where: { kind: 'file', name: `${ctx.map}.json` }, hint: 'use another map id, or pass --allow-existing to publish (a backup is made)' }));
    }
    return {
      result: {
        map: ctx.map,
        name: model.name,
        dir: ctx.dir,
        rev: doc.rev,
        hash: doc.hash,
        navMeshPadding: model.navMeshPadding,
        territory: territory.describe(),
      },
      diagnostics,
      artifacts: [
        { kind: 'map', path: ctx.paths.map },
        { kind: 'territory', path: ctx.paths.territory },
      ],
    };
  },
};
