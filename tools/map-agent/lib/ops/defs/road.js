// OWNER: W. The op road.route (a path around obstacles, drawn as a smooth road). defs/index.js already includes it, library.js is never edited.
// See tools/map-agent/R2_PLUMBING.md ("How to add an op") and lib/ops/README.water.md.

import * as P from '../params.js';
import { buildRoute, checkRoute, DEFAULT_MARGIN } from '../build/route.js';
import { buildRoadArea, checkRoadArea, ROAD_AREA_WIDTH, ROAD_AREA_SNAP } from '../build/roadArea.js';
import { excludeParam } from '../placement/exclude.js';
import { contextFor } from '../../validation/context.js';
import { repelPath, stripOf } from '../build/roadRepel.js';
import { trimPath } from '../build/roadCuts.js';
import { jsonClone } from '../util.js';
import { booleanRegions } from '../../geom/clip.js';

export const roadOps = [
  {
    name: 'road.route',
    kind: 'create',
    summary: 'Find a path from A to B around the obstacles (with a clearance) and draw it as a smooth road, as an ordinary road feature.',
    description:
      'The route is the exact shortest walkable path from "from" to "to" (through the optional "via" stops, in order) that keeps margin units between the road centre line and every obstacle edge; it is then smoothed (a curve through its corners that is checked against the obstacles) and drawn like road.add. ' +
      'It sees only what is ABOVE it in the batch: put it after the walls, water barrier, buildings and crossings, and after the points it joins (batch order: world first, then points, then roads). ' +
      'A road routed after a lake or river barrier goes through its fords and bridges by itself; give a crossing as a "via" stop to choose which one. ' +
      'Where a gap is too narrow for the margin the road squeezes through with less (warning OPS-149). A long road is cut into pieces of about 700 units (several road shapes, one feature). Deterministic.',
    params: {
      from: P.point('Start: [x, y], {x, y}, "@name" (e.g. "@Spawn", "@Ashen Hamlet South Gate") or a selector object.', { required: true }),
      to: P.point('End, same forms as from.', { required: true }),
      via: { type: 'array', items: P.point('A stop the road must pass, same forms as from.'), description: 'Stops between from and to, in order (a ford, a gate, a landmark).' },
      width: { type: 'number', required: true, min: 1, max: 400000, description: 'Full road width in world units.' },
      color: P.color('Road colour (a hex colour; query <map> palette lists the named ones, e.g. dirt_road).', { required: true }),
      ...P.groundEdge,
      ...P.groundRelief,
      name: P.name('Name of the road shapes (the editor default is "Road").'),
      margin: { type: 'number', min: 0, max: 400, default: DEFAULT_MARGIN, description: 'Clearance in world units between the road centre line and every obstacle edge (default 30; the navmesh padding is 10 of it). A gap too narrow for it is squeezed through with less.' },
      smooth: { type: 'any', format: 'smooth', default: true, description: 'true (default) or { tension 0..1, step 4..1000 }: smooth the path (the curve is checked against the obstacles; the taut path is used when it cannot be smoothed). false: the taut path.' },
      avoid: { type: 'array', items: P.shapeSpec('An area the road must not enter (ShapeSpec).'), description: 'Extra areas the road must stay out of (a camp, a field): ShapeSpecs, in addition to the obstacles.' },
      thin: { type: 'number', min: 0, max: 20, default: 1.5, description: 'Outline simplification tolerance in world units (0 = off), like road.add.' },
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => checkRoute(p, path, errors),
    example: { op: 'road.route', as: 'trail', name: 'Trail', from: [-1500, 1300], to: [1400, 1300], width: 44, color: '#b59b6a', margin: 30 },
    run(ctx, p) {
      return buildRoute(ctx, p);
    },
  },
  {
    name: 'road.area',
    kind: 'create',
    summary: 'An area (a plaza, a square, a yard) of road material from ANY polygon: the 3-tone road stack as insets of the polygon, so it melts into the roads that meet it.',
    description:
      'Takes the outline of the area (a ShapeSpec: {"type":"points","points":[[x,y],...]} for an irregular polygon, or any other shape / "@ref") and paints it as the same shoulder / body / core stack that road.add and road.route paint ' +
      '(colours #848a5a / #9a976c / #b9a880, the same feather and edge), the body and the core being the polygon shrunk by 12 % and 24 % of "width", the width of the road the area should blend with (default 190). ' +
      'The client merges zones of identical colour, feather, edge, height and order into ONE watercolour region, so where a road of that width and stack runs into the area, the road and the area read as one mass without a seam. ' +
      'The shoulder is the feature itself, the body and the core are the child features "<as>~body" and "<as>~core". Give "layers" to use another stack. ' +
      'The ink rim (edge) is on the outer shoulder only (edge 1); the body and the core have none (edge 0), so no ink lines run inside a road or an area. ' +
      'Roads and road areas (road.add, road.route, house.road, road.area) get the paint order zoneOrder 1 when none is given, one above the ground (0): they lie on the ground wash whatever the order of the ops (give zoneOrder 0 to opt out). ' +
      'The area MAGNETS to the roads near it: a road above it in the batch that passes within "snap" units (default 240) of the outline without touching it gets a road-wide connector from its centre line into the outline, so the area grows towards that road and they merge (the op says which roads: details.snapped). ' +
      'Put it after the washes it lies on and before what must lie on top of it (batch order: ground, roads and areas, then buildings and holes). Deterministic.',
    params: {
      shape: P.shapeSpec('The outline of the area (ShapeSpec: points for an irregular polygon, a ref, a blob ...). A shape with holes keeps them; several pieces are painted as several zones.', { required: true }),
      width: { type: 'number', min: 20, max: 2000, default: ROAD_AREA_WIDTH, description: 'The width of the roads this area should merge with: the body is the outline shrunk by 12 % of it, the core by 24 % (the ratios of the road stack: body 0.76, core 0.52 of the road width). Default 190.' },
      layers: {
        type: 'array',
        items: { type: 'object' },
        description: 'Optional: your own stack, widest first: [{ color, inset, feather, edge, height, zoneOrder }] (inset = how far the layer lies inside the outline: default 0 for the first and 12 % / 24 % of "width" for the next two). Colours are hex; feather / edge / height / zoneOrder as on colorZone.add. A layer whose inset eats the whole polygon is skipped (info OPS-195).',
      },
      snap: { type: 'number', min: 0, max: 2000, default: ROAD_AREA_SNAP, description: 'The magnet: a road that passes within this many units of the outline (its edge to the outline) without overlapping it gets a road-wide connector, so the area grows towards it and the two merge. 0 = off. Only roads ABOVE the op in the batch are seen; the three layers of a road stack count as one road.' },
      name: P.name('Name of the shoulder zones (default "Road area"); the body and the core add " body" / " core".'),
      exclude: excludeParam('the area'),
      thin: { type: 'number', min: 0, max: 20, default: 1.5, description: 'Outline simplification tolerance in world units (0 = off).' },
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => checkRoadArea(p, path, errors),
    example: { op: 'road.area', as: 'plaza', name: 'Crossroads place', shape: { type: 'points', points: [[-320, -180], [60, -260], [340, -120], [300, 160], [-40, 280], [-300, 120]] }, width: 190 },
    run(ctx, p) {
      return buildRoadArea(ctx, p);
    },
  },
  {
    name: 'road.repel',
    kind: 'edit',
    summary: 'Pushes roads away from what blocks walking (walls, rocks, forests, water barriers): the road keeps "clearance" from every obstacle edge; a gate or a bridge opening centres it.',
    description:
      'Takes roads ("target": a road feature like "@roads", a selector) and moves their centre lines away from the movement geometry of the map as it is at this op (everything that is not passable: walls, rocks, ' +
      'forest and lake barriers ...), so that the centre line keeps "clearance" units from every obstacle edge, kept in soft curves; the ends stay where they are (keepEnds). A point of the road inside an obstacle is pushed out ' +
      'through the nearest edge. A gap between two obstacles (a gate, a ford, a bridge opening) pushes the road from both sides, so the road ends up in the middle of the opening: nothing special is needed for gates. ' +
      'The roads of one stack (a shoulder, a body and a core with the same centre line) are moved together and stay one stack. Put it AFTER what the roads must keep off in the batch, or run it as a batch of its own. ' +
      'Pair it with the check road.edge_in_obstacle (validate): it finds roads whose body overlaps an obstacle, this op fixes them.',
    params: {
      target: P.target('The roads to move: a road feature ("@roads"), a selector.', { required: true }),
      clearance: { type: 'number', min: 10, max: 1000, default: 130, description: 'The distance in world units the centre line keeps from an obstacle edge (about half the road width plus a margin).' },
      step: { type: 'number', min: 20, max: 300, default: 50, description: 'Distance between the points of the road that are pushed.' },
      iterations: { type: 'integer', min: 1, max: 200, default: 40, description: 'Relaxation rounds.' },
      maxShift: { type: 'number', min: 10, max: 3000, default: 500, description: 'How far at most any point of the road may move.' },
      houseRoads: { type: 'boolean', default: false, description: 'true: also move the roads made by house.road (they end at a doorstep that touches a building on purpose; default false leaves them alone).' },
      keepEnds: { type: 'boolean', default: true, description: 'true: the two ends of every road stay where they are (they join other roads, a doorstep, the map edge).' },
    },
    example: { op: 'road.repel', target: { kind: 'road', limit: 1 }, clearance: 130 },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false }).filter((s) => s.raw?.road && Array.isArray(s.raw.road.path) && s.raw.road.path.length >= 2 && (p.houseRoads === true || s.raw.role !== 'house-road'));
      if (shapes.length === 0) ctx.fail('OPS-008', 'target: no road among the targets');
      const world = contextFor(ctx.visibleModel(), ctx.territory, { decorRegistry: ctx.decorSource });
      const region = world.built.ok ? world.movementUnion : [];
      const key = (path) => path.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).join(';');
      const groups = new Map();
      for (const sh of shapes) {
        const k = key(sh.raw.road.path);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(sh);
      }
      let stacks = 0;
      let maxMove = 0;
      let notClear = 0;
      for (const list of groups.values()) {
        const out = repelPath(list[0].raw.road.path, region, { clearance: p.clearance ?? 130, step: p.step ?? 50, iterations: p.iterations ?? 40, maxShift: p.maxShift ?? 500, keepEnds: p.keepEnds !== false });
        if (out.moved === 0) continue;
        stacks += 1;
        maxMove = Math.max(maxMove, out.maxMove);
        if (!out.clear) notClear += 1;
        for (const sh of list) {
          const ring = stripOf(out.path, sh.raw.road.width);
          if (!ring) continue;
          sh.raw.road.path = out.path.map((q) => ({ ...q }));
          sh.raw.points = ring;
        }
      }
      return { targets: shapes.map((s) => s.id), summary: `repelled ${stacks} road stack(s) (${shapes.length} shape(s)), the furthest point moved ${Math.round(maxMove)}${notClear ? `, ${notClear} stack(s) still touch an obstacle` : ''}` };
    },
  },
  {
    name: 'road.trim',
    kind: 'edit',
    summary: 'Cuts roads where they run into what blocks walking (walls, water, forests, rocks): the parts inside the obstacles (and "margin" round them) are taken away, a road cut in the middle becomes two.',
    description:
      'Takes roads ("target": "@roads", a selector) and keeps only the parts of their centre lines that are clear of the movement geometry of the map as it is at this op (everything that is not passable: walls, rocks, forests, ' +
      'water barriers ...) by "margin" units; a part shorter than "minLength" is dropped, and a road cut in the MIDDLE is split in two (the second part is a copy of the whole stack with a fresh id). The roads of one stack ' +
      '(shoulder, body, core with one centre line) are cut together and stay one stack. Roads made by house.road are left alone (they end at a doorstep on purpose) unless "houseRoads" is true. ' +
      'Use it for tracks that were drawn through a forest or a rock: cut them where the obstacle begins, or run road.tunnel first if the road should pass through.',
    params: {
      target: P.target('The roads to cut: a road feature ("@roads"), a selector.', { required: true }),
      margin: { type: 'number', min: 0, max: 600, default: 0, description: 'The clearance in world units kept between a remaining road and an obstacle edge (a road end this far from the obstacle).' },
      minLength: { type: 'number', min: 10, max: 2000, default: 80, description: 'Parts shorter than this are dropped.' },
      houseRoads: { type: 'boolean', default: false, description: 'true: also cut the roads made by house.road.' },
      against: { type: 'object', description: 'Cut only at some of the obstacles instead of everything that blocks walking: { kinds: ["Barrier"] } = obstacle polygons of these kinds (case-insensitive), { skipRoles: [...] } = leave out polygons with these roles. Water barriers are kind Barrier, so { kinds: ["Barrier"] } is the water alone (trees are not obstacle polygons: their bubbles block only in the compiled map, so this option never sees them).' },
    },
    example: { op: 'road.trim', target: { kind: 'road', limit: 1 }, margin: 10 },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false }).filter((s) => s.raw?.road && Array.isArray(s.raw.road.path) && s.raw.road.path.length >= 2 && (p.houseRoads === true || s.raw.role !== 'house-road'));
      if (shapes.length === 0) ctx.fail('OPS-008', 'target: no road among the targets');
      const world = contextFor(ctx.visibleModel(), ctx.territory, { decorRegistry: ctx.decorSource });
      let region = world.built.ok ? world.movementUnion : [];
      if (p.against) {
        const kinds = new Set((p.against.kinds ?? []).map((k) => String(k).toLowerCase()));
        const skip = new Set(p.against.skipRoles ?? []);
        const polys = ctx.shapeViews().filter((s) => s.kind === 'polygon' && s.raw.passable !== true && (kinds.size === 0 || kinds.has(String(s.raw.kind ?? '').toLowerCase())) && !skip.has(s.raw.role)).map((s) => ({ points: s.raw.points, holes: [] }));
        region = polys.length > 1 ? booleanRegions('union', polys) : polys;
      }
      const key = (path) => path.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).join(';');
      const groups = new Map();
      for (const sh of shapes) {
        const k = key(sh.raw.road.path);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(sh);
      }
      let cutStacks = 0;
      let removed = 0;
      let extra = 0;
      for (const list of groups.values()) {
        const pieces = trimPath(list[0].raw.road.path, region, { margin: p.margin ?? 0, minLength: p.minLength ?? 80 });
        if (pieces.length === 1 && key(pieces[0]) === key(list[0].raw.road.path)) continue;
        cutStacks += 1;
        for (const sh of list) {
          const fresh = pieces.map((piece) => ({ piece, ring: stripOf(piece, sh.raw.road.width) })).filter((x) => x.ring);
          if (fresh.length === 0) {
            ctx.model.removeById(sh.id);
            removed += 1;
            continue;
          }
          sh.raw.road.path = fresh[0].piece.map((q) => ({ ...q }));
          sh.raw.points = fresh[0].ring;
          for (const x of fresh.slice(1)) {
            const copy = jsonClone(sh.raw);
            copy.id = crypto.randomUUID();
            delete copy.groupId;
            copy.road.path = x.piece.map((q) => ({ ...q }));
            copy.points = x.ring;
            ctx.emit.adopt('colorZone', copy);
            extra += 1;
          }
        }
      }
      return { targets: shapes.map((s) => s.id), summary: `cut ${cutStacks} road stack(s): ${extra} extra part(s), ${removed} shape(s) that lay wholly in obstacles removed` };
    },
  },
];
