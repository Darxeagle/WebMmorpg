import path from 'node:path';
import { MAP_PARAM } from '../cli/params.js';
import { contextFor } from '../validation/context.js';
import { runQuery, QUERY_WHATS } from '../query/run.js';
import { paletteFileForContext } from '../ground/palette.js';
import { decorFileForContext } from '../decor/registry.js';

/** @type {import('./_registry.js').Command} */
export default {
  name: 'query',
  summary: 'Ask the map: summary, names, list, at, nearest, measure, free (find free positions), empty (largest empty circle), los, path, field (travel distances from Spawn), tags (the features the ops made), palette (the named ground colours: id, label, colour, what each is for, how many zones of this map use exactly that colour), decor (the decor types: groups, description, base colour, what they block, footprint size, how this map uses them). Read-only.',
  params: {
    map: MAP_PARAM,
    what: { type: 'string', required: true, positional: 1, enum: [...QUERY_WHATS], description: 'summary | names | list | at | nearest | measure | free | empty | los | path | field | tags | palette | decor' },
    x: { type: 'number', description: 'x of the position (at, nearest, los/path start, field origin). A negative value needs the = form: --x=-250' },
    y: { type: 'number', description: 'y of the position (Y points down)' },
    x2: { type: 'number', description: 'x of the second position (los, path)' },
    y2: { type: 'number', description: 'y of the second position (los, path)' },
    r: { type: 'number', min: 0, description: 'radius: at = search radius for nearby points (20); nearest = maximum distance; free = clearance each position needs (20)' },
    id: { type: 'string', description: 'object id (measure) or zone id (free, empty)' },
    name: { type: 'string', description: 'exact object name (measure) or zone name (free, empty)' },
    kind: { type: 'string', description: 'list/nearest filter: obstacle rect polygon grid forest bushes zone point decor colorzone road baked all (forest, bushes = the obstacle polygons of kind Forest, Bushes)' },
    like: { type: 'string', description: 'list/nearest filter: name contains this text (case-insensitive); tags: the feature tag contains it (with --tree a matching feature keeps all its children in the tree, also those whose own tag lacks the text)' },
    bbox: { type: 'string', description: 'TWO CORNERS "minX,minY,maxX,maxY" (max > min; NOT x,y,w,h: preview --crop is x,y,w,h, use --rect for that form): list filter, or the region for free/empty. Negatives need the = form: --bbox=-100,-100,100,100' },
    rect: { type: 'string', description: 'The same box as --bbox but as "x,y,w,h" (top-left corner, then width and height: the form preview --crop takes), e.g. --rect=-300,-300,200,200 is x -300..-100, y -300..-100. Exclusive with --bbox.' },
    limit: { type: 'integer', min: 1, max: 5000, description: 'list/tags: page size (200); nearest: how many (3)' },
    offset: { type: 'integer', min: 0, description: 'list/tags: skip this many' },
    count: { type: 'integer', min: 1, max: 5000, description: 'free: how many positions (1)' },
    spacing: { type: 'number', min: 0, description: 'free: minimum distance between positions (2 * r)' },
    cell: { type: 'integer', min: 1, max: 1000, description: 'raster cell size in world units (free/empty 10, field 25)' },
    anywhere: { type: 'boolean', description: 'free: also accept ground Spawn cannot reach' },
    noClamp: { type: 'boolean', description: 'path: do not move endpoints onto walkable ground' },
    batch: { type: 'string', description: 'tags: only the features made by the batch with exactly this label' },
    tree: { type: 'boolean', description: 'tags: always return `tree`, the matched features nested under their parents with shape counts (it is returned anyway when any feature has a parent or children)' },
    staleOf: { type: 'string', description: 'tags: path of a batch file; lists only the features of ITS label that its ops no longer create (what apply reports as OPS-118)' },
  },
  mutates: false,
  async run(ctx, args) {
    const { territory } = ctx.tryTerritory(); // no/corrupt territory: shape queries still work, walkable ones say so (QRY-003)
    const qctx = contextFor(ctx.doc.model, territory, { extras: ctx.doc.extras, mapId: ctx.map, decorRegistry: decorFileForContext(ctx) });
    const flags = { ...args, ...(args.staleOf !== undefined ? { staleOf: path.resolve(ctx.cwd, args.staleOf) } : {}), ...(args.what === 'palette' ? { palette: paletteFileForContext(ctx) } : {}), ...(args.what === 'decor' ? { decor: decorFileForContext(ctx) } : {}) };
    const { result, diagnostics, summary } = runQuery(qctx, args.what, flags);
    return { result, diagnostics, summary };
  },
};
