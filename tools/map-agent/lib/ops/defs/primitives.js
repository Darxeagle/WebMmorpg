// Round 1 creating ops: single primitives. Every shape is created through ctx.emit (lib/ops/emit.js); the
// naming contract (unique names, one Spawn, Home names) is enforced by lib/ops/guards.js after the op.

import { smoothPath } from '../../geom/poly.js';
import { SPAWN_NAME, SPAWN_KIND, HOME_KIND, homeName, isHomeName } from '../../kernel/contract.js';
import { OPS_CODES } from '../codes.js';
import { readSmooth } from '../points.js';
import { obstacleFlagsOf } from '../../doc/shapes.js';
import * as P from '../params.js';
import { lookFlagsOf, checkDrawnVertices } from '../lookFlags.js';
import { excludeParam, subtractExcluded } from '../placement/exclude.js';

const WALL = '#7b7468';

export const primitiveOps = [
  {
    name: 'rect.add',
    kind: 'create',
    summary: 'Add one rotated rectangular obstacle (a wall segment, a block, a crate).',
    description: 'rot is in whole degrees, clockwise on screen (y down), 0 = +x. A fractional rot is rounded (warning OPS-103). Width and height are whole numbers >= 1.',
    params: {
      ...P.centre,
      w: { type: 'number', required: true, min: 1, max: 400000, description: 'Width in world units (along the rotated x axis).' },
      h: { type: 'number', required: true, min: 1, max: 400000, description: 'Height in world units.' },
      rot: { type: 'number', default: 0, description: 'Rotation in degrees, clockwise on screen.' },
      name: P.name(),
      color: P.color('Obstacle colour (merged per colour at compile).'),
      kind: { type: 'string', description: 'Free-text label (e.g. "Wall"). A rect is never a forest or a thicket: only a polygon labelled exactly "Forest" or "Bushes" is (forest.add, bushes.add).' },
      npc: { type: 'string', description: 'NPC label some obstacles carry.' },
      ...P.obstacleFlags,
      ...P.obstacleLook,
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => P.checkCentre(p, path, errors),
    example: { op: 'rect.add', as: 'gatehouse', cx: 0, cy: -300, w: 200, h: 60, rot: 0, color: WALL, name: 'Gatehouse' },
    run(ctx, p) {
      const c = P.readCentre(ctx, p);
      ctx.emit.rect({ cx: c.x, cy: c.y, w: p.w, h: p.h, rot: p.rot, name: p.name, color: p.color, kind: p.kind, npc: p.npc, extra: p.extra, flags: { ...obstacleFlagsOf(p), ...lookFlagsOf(ctx, p, { kind: p.kind }) } });
    },
  },

  {
    name: 'polygon.add',
    kind: 'create',
    summary: 'Add an obstacle polygon from a ShapeSpec (cliff, lake body, wall stroke ...).',
    description: 'The shape may be any ShapeSpec. Obstacle polygons are single rings: a shape with holes is split into hole-free pieces (holes: "split", default) or refused (holes: "error").',
    params: {
      shape: P.shapeSpec('The area (ShapeSpec): points, rect, regular, ellipse, blob, roundedRect, strip, offset, boolean, ref, territory.', { required: true }),
      name: P.name(),
      color: P.color('Obstacle colour.'),
      kind: { type: 'string', description: 'Free-text label (e.g. "Cliff", "Water"). The labels with a meaning are exactly "Forest" (a forest: use forest.add) and "Bushes" (a walk-through thicket: use bushes.add, which also sets the flags it needs).' },
      holes: { type: 'string', enum: ['split', 'error'], default: 'split', description: 'What to do when the shape has holes.' },
      exclude: excludeParam('the shape'),
      ...P.obstacleFlags,
      ...P.obstacleLook,
      extra: P.extra,
      order: P.order,
    },
    example: { op: 'polygon.add', as: 'rocks', shape: { type: 'blob', cx: 600, cy: 300, rx: 140, ry: 90, roughness: 0.3 }, color: '#5b5750', kind: 'Cliff' },
    run(ctx, p) {
      const { region, cut } = subtractExcluded(ctx, ctx.shape(p.shape, 'shape'), p.exclude, 'exclude');
      const look = lookFlagsOf(ctx, p, { kind: p.kind });
      const made = ctx.emit.polygons(region, { as: 'polygon', name: p.name, color: p.color, kind: p.kind, extra: p.extra, flags: { ...obstacleFlagsOf(p), ...look }, holes: p.holes, rel: 'shape' });
      if (Object.keys(look).length > 0) checkDrawnVertices(ctx, made, 'the polygon');
      return cut ? { details: { exclude: cut } } : undefined;
    },
  },

  {
    name: 'zone.add',
    kind: 'create',
    summary: 'Add a named gameplay zone (monster camp, plaza ...). Zone names are contract names and unique.',
    description: 'A zone is ONE hole-free polygon; the server finds zones by exact name. The name must be unique in the map.',
    params: {
      name: { type: 'string', required: true, minLength: 1, maxLength: 120, description: 'Exact zone name (contract name).' },
      kind: { type: 'string', default: 'MobSpawn', description: 'Free-text label with no server behaviour.' },
      shape: P.shapeSpec('The area (ShapeSpec).', { required: true }),
      color: P.color('Optional display colour.'),
      confirmRename: P.confirmRename(),
      extra: P.extra,
      order: P.order,
    },
    example: { op: 'zone.add', as: 'camp-a', name: 'Camp A', kind: 'MobSpawn', shape: { type: 'blob', cx: -900, cy: 500, r: 200, roughness: 0.2 } },
    run(ctx, p) {
      const region = ctx.shape(p.shape, 'shape');
      const zone = ctx.emit.zone(region, { name: p.name, kind: p.kind, color: p.color, extra: p.extra, rel: 'shape' });
      if (!zone) ctx.fail(OPS_CODES.E_OUTSIDE, `zone "${p.name}" lies completely outside the territory (territory policy "clip")`, { hint: 'move it inside the territory', where: { kind: 'zone', name: p.name } });
    },
  },

  {
    name: 'point.add',
    kind: 'create',
    summary: 'Add a named point marker (gate, tower, POI). Not for Spawn or Home points: use spawn.set / home.set.',
    params: {
      name: { type: 'string', required: true, minLength: 1, maxLength: 120, description: 'Point name (unique unless the kind is decorative, e.g. Tower).' },
      kind: { type: 'string', minLength: 1, checkedRequired: true, description: 'Free-text label (e.g. "Gate", "Tower"). Required; the one exception: a point named "Spawn" or "<Npc> Home" without a kind is answered with the pointer to spawn.set / home.set.' },
      at: P.point('Position: [x, y], {x, y}, "@name" or a selector object.', { required: true }),
      confirmRename: P.confirmRename(),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => {
      if (p.kind === undefined && p.name !== SPAWN_NAME && !isHomeName(p.name)) errors.push({ path: `${path}.kind`, message: 'required' });
    },
    example: { op: 'point.add', as: 'north-gate', name: 'North Gate', kind: 'Gate', at: [0, -320] },
    run(ctx, p) {
      if (p.name === SPAWN_NAME || p.kind === SPAWN_KIND) ctx.fail(OPS_CODES.E_SPAWN, `"${SPAWN_NAME}" points are managed by spawn.set`, { hint: 'use {"op":"spawn.set","at":[x,y]}: it creates the single Spawn or moves the existing one' });
      if (p.kind === HOME_KIND || (p.kind === undefined && isHomeName(p.name))) ctx.fail(OPS_CODES.E_HOME, `"${HOME_KIND}" points are managed by home.set`, { hint: 'use {"op":"home.set","npc":"Name","at":[x,y]}: it builds the "<Npc> Home" name verbatim' });
      const at = ctx.point(p.at, 'at');
      ctx.emit.point({ x: at.x, y: at.y, name: p.name, kind: p.kind, extra: p.extra });
    },
  },

  {
    name: 'spawn.set',
    kind: 'set',
    summary: 'Create the single Spawn point, or move it if it exists (exactly one Spawn per map).',
    params: { at: P.point('Position: [x, y], {x, y}, "@name" or a selector object.', { required: true }) },
    example: { op: 'spawn.set', as: 'spawn', at: [0, 1200] },
    run(ctx, p) {
      const at = ctx.point(p.at, 'at');
      const existing = ctx.model.points.filter((pt) => pt.name === SPAWN_NAME || pt.kind === SPAWN_KIND);
      if (existing.length > 1) ctx.fail(OPS_CODES.E_SPAWN, `the map has ${existing.length} Spawn points; exactly one is allowed`, { hint: 'delete the extra ones first: shape.delete with a selector for them', where: { kind: 'point', id: existing[1].id } });
      if (existing.length === 1) {
        const s = existing[0];
        if (s.name !== SPAWN_NAME || s.kind !== SPAWN_KIND) ctx.fail(OPS_CODES.E_SPAWN, `the existing spawn-like point "${s.name}" (kind "${s.kind}") is not a proper Spawn`, { hint: 'fix it with shape.set { name: "Spawn", kind: "Spawn" } first', where: { kind: 'point', id: s.id } });
        s.x = Math.round(at.x);
        s.y = Math.round(at.y);
        return { targets: [s.id] };
      }
      return { targets: [ctx.emit.point({ x: at.x, y: at.y, name: SPAWN_NAME, kind: SPAWN_KIND }).id] };
    },
  },

  {
    name: 'home.set',
    kind: 'set',
    summary: 'Create the home point of a stationary NPC ("<Npc> Home", kind Home), or move it if it exists.',
    description: 'The point is named "<npc> Home" with the NPC name used verbatim (case and inner spacing matter; leading/trailing whitespace is an error). The NPC finds its post by this exact name.',
    params: {
      npc: { type: 'string', required: true, minLength: 1, maxLength: 100, description: 'NPC name exactly as in the NPC data.' },
      at: P.point('Position: [x, y], {x, y}, "@name" or a selector object.', { required: true }),
    },
    example: { op: 'home.set', as: 'maren-home', npc: 'Elder Maren', at: [120, 80] },
    run(ctx, p) {
      let name;
      try {
        name = homeName(p.npc);
      } catch (err) {
        ctx.fail(OPS_CODES.E_HOME, `npc: ${err.message}`, { hint: 'the NPC name is used verbatim: remove leading/trailing whitespace' });
      }
      const at = ctx.point(p.at, 'at');
      const existing = ctx.model.points.find((pt) => pt.name === name);
      if (existing) {
        if (existing.kind !== HOME_KIND) ctx.fail(OPS_CODES.E_NAME_TAKEN, `a point named "${name}" already exists with kind "${existing.kind}"`, { where: { kind: 'point', id: existing.id } });
        existing.x = Math.round(at.x);
        existing.y = Math.round(at.y);
        return { targets: [existing.id] };
      }
      return { targets: [ctx.emit.point({ x: at.x, y: at.y, name, kind: HOME_KIND }).id] };
    },
  },

  {
    name: 'colorZone.add',
    kind: 'create',
    summary: 'Add a ground colour region (painter order = creation order; use shape.reorder to change it).',
    description:
      'Colour zones are single rings painted in array order (later = on top). A shape with holes is split into hole-free pieces. Use {"type":"territory"} for a ground wash over the whole map. ' +
      'A ground zone is a polygon and a colour (no materials): pick the colour from the named ones of query <map> palette or use any hex colour. ' +
      'Optional feather (px, 0..255) and edge (0..1.2) tune the watercolour edge; leave them out and the client picks them from the colour (query <map> palette lists the recommended values per colour). ' +
      'Optional height (cm, -2000..2000) gives the zone relief: a positive one is a raised rock / cliff that casts a shadow, a negative one a descent / pit / sea shaded inside; zones are painted lowest first, and zoneOrder (-1000..1000, stored as the zone field "order") breaks ties between zones of one height. ' +
      'Zones with the same colour, feather, edge, height and zoneOrder merge into one watercolour region in the client.',
    params: {
      shape: P.shapeSpec('The area (ShapeSpec).', { required: true }),
      color: P.color('Ground colour (a hex colour; query <map> palette lists the named ones).', { required: true }),
      ...P.groundEdge,
      ...P.groundRelief,
      name: P.name(),
      exclude: excludeParam('the shape'),
      extra: P.extra,
      order: P.order,
    },
    example: { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45', name: 'Ground wash' },
    run(ctx, p) {
      const { region, cut } = subtractExcluded(ctx, ctx.shape(p.shape, 'shape'), p.exclude, 'exclude');
      ctx.emit.polygons(region, { as: 'colorZone', name: p.name, color: p.color, feather: p.feather, edge: p.edge, height: p.height, zoneOrder: p.zoneOrder, extra: p.extra, holes: 'split', rel: 'shape' });
      return cut ? { details: { exclude: cut } } : undefined;
    },
  },

  {
    name: 'road.add',
    kind: 'create',
    summary: 'Add a road: a ground-colour strip along a centre line (non-blocking), optionally smoothed.',
    description: 'Stored like the editor\'s road tool: a colour zone with road:{path,width}. With smooth the centre line becomes a curve through your control points (its samples are stored as road.path); the strip outline is thinned (thin = max deviation in world units, 0 keeps Clipper\'s dense outline).',
    params: {
      path: P.pathOf('Centre line, at least 2 points ([x, y], {x, y} or "@alias").', 2, { required: true }),
      width: { type: 'number', required: true, min: 1, max: 400000, description: 'Full strip width in world units.' },
      color: P.color('Road colour (a hex colour; query <map> palette lists the named ones, e.g. dirt_road).', { required: true }),
      ...P.groundEdge,
      ...P.groundRelief,
      name: P.name('Name (the editor default is "Road").'),
      smooth: P.smooth(),
      thin: { type: 'number', min: 0, max: 20, default: 1.5, description: 'Outline simplification tolerance in world units (0 = off).' },
      extra: P.extra,
      order: P.order,
    },
    example: { op: 'road.add', as: 'main-road', name: 'Main road', path: [[0, 1200], [200, 700], [100, 100], [-300, -250]], width: 44, color: '#b59b6a', smooth: true },
    run(ctx, p) {
      let pts = ctx.path(p.path, 'path');
      const smooth = readSmooth(p.smooth);
      if (smooth) pts = smoothPath(pts, smooth);
      ctx.emit.road({ path: pts, width: p.width, color: p.color, feather: p.feather, edge: p.edge, height: p.height, zoneOrder: p.zoneOrder, name: p.name, thin: p.thin, extra: p.extra });
    },
  },

  {
    name: 'grid.add',
    kind: 'create',
    summary: 'Add a tile grid (interiors, buildings): a rectangle of cells where chosen cells are walls.',
    description: 'Width and height snap to whole cells of cellSize. walls lists [row, column] pairs (0-based, row 0 at the top before rotation); a wall cell becomes an obstacle.',
    params: {
      ...P.centre,
      w: { type: 'number', required: true, min: 1, max: 400000, description: 'Width (snapped to whole cells).' },
      h: { type: 'number', required: true, min: 1, max: 400000, description: 'Height (snapped to whole cells).' },
      cellSize: { type: 'integer', default: 25, min: 1, max: 500, description: 'Cell edge length in world units.' },
      rot: { type: 'number', default: 0, description: 'Rotation in degrees, whole degrees (rounded).' },
      walls: { type: 'array', items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', min: 0 } }, description: 'Wall cells as [row, column] pairs.' },
      color: P.color('Floor/wall colour (optional).'),
      name: P.name(),
      ...P.obstacleFlags,
      ...P.massLook,
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => P.checkCentre(p, path, errors),
    example: { op: 'grid.add', as: 'hut', cx: 400, cy: 400, w: 100, h: 75, cellSize: 25, walls: [[0, 0], [0, 1], [0, 2], [0, 3], [2, 0], [2, 1], [2, 3]], name: 'Hut' },
    run(ctx, p) {
      const c = P.readCentre(ctx, p);
      ctx.emit.grid({ cx: c.x, cy: c.y, w: p.w, h: p.h, cellSize: p.cellSize, rot: p.rot, color: p.color, name: p.name, walls: p.walls, extra: p.extra, flags: { ...obstacleFlagsOf(p), ...lookFlagsOf(ctx, p, { kind: 'Grid' }) } });
    },
  },
];
