import { compileWorking } from '../compile/compileWorking.js';
import { sha256Hex } from '../kernel/hash.js';
import { findingCounts } from '../cli/summary.js';
import { MAP_PARAM } from '../cli/params.js';
import { decorFileForContext } from '../decor/registry.js';

/** @type {import('./_registry.js').Command} */
export default {
  name: 'compile',
  summary: 'Headless "Save All": bake obstacles per colour, compile server geojson + client json into work/<map>/out/.',
  params: { map: MAP_PARAM },
  mutates: true,
  async run(ctx) {
    const res = compileWorking({ doc: ctx.doc, territory: ctx.territory, now: ctx.now, decorRegistry: decorFileForContext(ctx) });
    return {
      summary: {
        rev: res.rev,
        mapUpdated: res.mapUpdated,
        walkable: { polygons: res.stats.walkable.polygons, holes: res.stats.walkable.holes },
        bakedObstacles: res.stats.bakedObstacles,
        bakedColors: res.stats.bakedColors.length,
        serverBytes: Buffer.byteLength(res.serverText),
        clientBytes: Buffer.byteLength(res.clientText),
        findings: findingCounts(res.diagnostics),
      },
      result: {
        rev: res.rev,
        hash: res.hash,
        mapUpdated: res.mapUpdated,
        outputs: {
          server: { path: res.serverPath, bytes: Buffer.byteLength(res.serverText), sha256: sha256Hex(res.serverText) },
          client: { path: res.clientPath, bytes: Buffer.byteLength(res.clientText), sha256: sha256Hex(res.clientText) },
        },
        stats: res.stats,
      },
      diagnostics: res.diagnostics,
      artifacts: [
        { kind: 'server-geojson', path: res.serverPath, bytes: Buffer.byteLength(res.serverText), sha256: sha256Hex(res.serverText) },
        { kind: 'client-json', path: res.clientPath, bytes: Buffer.byteLength(res.clientText), sha256: sha256Hex(res.clientText) },
      ],
    };
  },
};
