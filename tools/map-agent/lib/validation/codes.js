// The validation check catalogue: one row per check id with its diagnostic code (VAL-NNN), default severity, whether
// it is objective (a derivable fact) or heuristic (a judgement / threshold), its priority tier and whether it belongs
// to the cheap subset. Codes are registered with the shared diagnostics catalogue on import.
//
// Code ranges follow the toolkit convention: 001-099 default-error checks, 101-199 default warn/info checks (a
// finding may be emitted at another severity than the catalogue default: e.g. a zone that is mostly outside the
// territory is an error while a slightly outside one is a warning, and --strict promotes chosen warnings to errors).
// Never reuse or renumber a published code.
//
// Namespaces: schema (data shape), geom (single outlines), terr (territory), name (naming contract), compile (the
// compile bake), reach (walkable / reachable), zone (gameplay zones), cz (ground colour zones), decor (billboard props), obst (obstacles), forest and bushes (the vegetation polygons),
// look (the parchment look: heights, holes, drawn vs collision), lint (composition metrics, opt-in), contract (server config cross-check, opt-in).
// VAL-183 (obst.flags_stored: "passable / shootThrough are stored for the future server") is retired: the flags are effective now. Its number is not reused.

import { registerCodes } from '../kernel/diagnostics.js';
import { VERTEX_LIMIT, LOOK_MASS_TOLERANCE, LOOK_DOOR_SIDE_WALL, LOOK_HOLE_BLOCKER_FRACTION } from '../kernel/limits.js';
import { MAX_HEIGHT_CM, DEPTH_RANGE } from '../kernel/look.js';

/**
 * @typedef {object} CheckMeta
 * @property {string} code VAL-NNN
 * @property {'error'|'warn'|'info'} level default severity
 * @property {'objective'|'heuristic'} kind
 * @property {'P0'|'P1'|'P2'} tier P0 = the v1 set recommended in the design report
 * @property {boolean} cheap member of the cheap subset (level 'cheap')
 * @property {string} summary what the check looks for (also the diagnostic code summary)
 * @property {boolean} [lint] only runs with --lint
 * @property {boolean} [config] only runs with --config <dir>
 * @property {boolean} [territory] needs a territory (skipped without one)
 * @property {number} [aggregateFrom] findings of this check (one severity) fold into ONE diagnostic from this many on (default
 *   report.js AGGREGATE_FROM = 4); a check whose findings are expected noise (ground paint over the territory edge) folds from 2
 */

/** @type {Record<string, CheckMeta>} */
export const CHECKS = {
  // ---- schema ----------------------------------------------------------------------------------------
  'schema.shape': { code: 'VAL-001', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'Map header malformed (mapId, name or navMeshPadding missing or out of range).' },
  'schema.mapid': { code: 'VAL-002', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'mapId is not a valid id or differs from the map folder name.' },
  'schema.id_missing': { code: 'VAL-003', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'A shape has no id.' },
  'schema.id_duplicate': { code: 'VAL-004', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'Two shapes share an id (ids must be unique across all arrays).' },
  'schema.number_invalid': { code: 'VAL-005', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'A coordinate, size or rotation is not a finite number.' },
  'schema.grid_walls': { code: 'VAL-006', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'A grid object has a wrong cellSize or a walls array of the wrong length.' },
  'schema.obstacle_flag': { code: 'VAL-007', level: 'error', kind: 'objective', tier: 'P1', cheap: true, summary: 'An obstacle flag (invisible, passable, shootThrough) is not true or false, or sits on a shape that is no obstacle.' },
  'schema.color_format': { code: 'VAL-101', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A colour is not written as a hex colour (#rgb, #rrggbb or #rrggbbaa).' },
  'schema.coord_not_integer': { code: 'VAL-102', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'An authored coordinate is not a whole number.' },
  'schema.padding': { code: 'VAL-103', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: 'navMeshPadding differs from the convention (10).' },
  'schema.kind_empty': { code: 'VAL-104', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A zone or point has an empty kind.' },
  'schema.unknown_field': { code: 'VAL-105', level: 'info', kind: 'objective', tier: 'P1', cheap: false, summary: 'Unknown top-level keys are present (kept untouched).' },
  'schema.group_dangling': { code: 'VAL-106', level: 'warn', kind: 'objective', tier: 'P2', cheap: false, summary: 'A group lists a member id that does not exist.' },
  'schema.limits': { code: 'VAL-107', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: 'Too many obstacles, decor objects or blocking decor footprints in one map (more than 1500 decor objects is an error).' },
  'schema.decor': { code: 'VAL-008', level: 'error', kind: 'objective', tier: 'P1', cheap: true, summary: 'A decor object has no type, a scale outside 0.6 .. 1.6, a colour that is not #rrggbb or a flip that is not true or false.' },

  // ---- geom ------------------------------------------------------------------------------------------
  'geom.too_few_points': { code: 'VAL-010', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'A polygon has fewer than 3 vertices.' },
  'geom.zero_area': { code: 'VAL-011', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'A polygon covers no area.' },
  'geom.self_intersection': { code: 'VAL-012', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'A polygon crosses itself (a ground colour zone with this shape is not drawn by the game client).' },
  'geom.duplicate_point': { code: 'VAL-110', level: 'warn', kind: 'objective', tier: 'P0', cheap: true, summary: 'A polygon has consecutive duplicate vertices.' },
  'geom.rect_degenerate': { code: 'VAL-111', level: 'warn', kind: 'objective', tier: 'P1', cheap: true, summary: 'A rectangle or grid has no width or height.' },
  'geom.vertex_count': { code: 'VAL-112', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: `A polygon has more than ${VERTEX_LIMIT} vertices.` },

  // ---- terr ------------------------------------------------------------------------------------------
  'terr.no_territory': { code: 'VAL-020', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'The map has no usable territory (missing or corrupt territory.json).' },
  'terr.point_outside': { code: 'VAL-022', level: 'error', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'A point lies outside the territory.' },
  'terr.obstacle_outside': { code: 'VAL-120', level: 'warn', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'Obstacles lie outside the territory (a warning when mostly outside, info when they only straddle the edge).' },
  'terr.zone_outside': { code: 'VAL-121', level: 'warn', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'A zone lies (partly) outside the territory.' },
  'terr.sanity': { code: 'VAL-123', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, territory: true, summary: 'The territory is tiny, very detailed or made of separate pieces.' },
  'terr.decor_outside': { code: 'VAL-124', level: 'warn', kind: 'objective', tier: 'P1', cheap: true, territory: true, summary: 'A decor object lies outside the territory (nobody can reach or see it).' },
  'terr.colorzone_outside': { code: 'VAL-122', level: 'info', kind: 'objective', tier: 'P2', cheap: false, territory: true, aggregateFrom: 2, summary: 'Ground colour is painted outside the territory (wasted).' },

  // ---- name ------------------------------------------------------------------------------------------
  'name.spawn_missing': { code: 'VAL-030', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'No point named exactly "Spawn".' },
  'name.spawn_multiple': { code: 'VAL-031', level: 'error', kind: 'objective', tier: 'P0', cheap: true, summary: 'More than one point named "Spawn" (the first wins silently).' },
  'name.spawn_variant': { code: 'VAL-130', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, summary: 'A spawn-like name or kind that does not match the contract exactly.' },
  'name.empty': { code: 'VAL-131', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, summary: 'A zone or point has an empty name (nothing can reference it).' },
  'name.whitespace': { code: 'VAL-132', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, summary: 'A name has leading, trailing or doubled spaces (names are matched exactly).' },
  'name.duplicate_zone': { code: 'VAL-133', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, summary: 'Two zones share a name (the first wins silently).' },
  'name.duplicate_point': { code: 'VAL-134', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, summary: 'Two points share a name (the first wins silently).' },
  'name.home_pattern': { code: 'VAL-135', level: 'info', kind: 'objective', tier: 'P1', cheap: false, summary: 'A Home point is not named "<Npc> Home", or such a name has another kind.' },
  'name.zone_point_clash': { code: 'VAL-136', level: 'info', kind: 'objective', tier: 'P2', cheap: false, summary: 'The same name is used for a zone and for a point.' },

  // ---- compile ---------------------------------------------------------------------------------------
  'compile.throws': { code: 'VAL-040', level: 'error', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'The compile bake threw an exception.' },
  'compile.empty_walkable': { code: 'VAL-041', level: 'error', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'The walkable area is empty.' },
  'compile.geojson_shape': { code: 'VAL-042', level: 'error', kind: 'objective', tier: 'P0', cheap: false, territory: true, summary: 'The compiled server file is malformed (features, rings, counts).' },
  'compile.walkable_pinch': { code: 'VAL-140', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, territory: true, summary: 'The walkable area has a zero-width pinch.' },
  'compile.walkable_fraction': { code: 'VAL-141', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, territory: true, summary: 'Less than a quarter of the territory is walkable.' },

  // ---- reach -----------------------------------------------------------------------------------------
  'reach.spawn_unwalkable': { code: 'VAL-050', level: 'error', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'The Spawn point is not on walkable ground.' },
  'reach.spawn_isolated': { code: 'VAL-051', level: 'error', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'Spawn sits in a small pocket cut off from most of the walkable area.' },
  'reach.zone_no_walkable': { code: 'VAL-052', level: 'error', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'A zone has (almost) no walkable area: what spawns there stands in the void.' },
  'reach.point_unwalkable': { code: 'VAL-150', level: 'warn', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'A point is not on walkable ground (inside an obstacle or its padding).' },
  'reach.point_unreachable': { code: 'VAL-151', level: 'warn', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'A point is walkable but cut off from Spawn.' },
  'reach.zone_unreachable': { code: 'VAL-152', level: 'warn', kind: 'objective', tier: 'P0', cheap: true, territory: true, summary: 'A zone has walkable ground but none of it is reachable from Spawn.' },
  'reach.narrow_passage': { code: 'VAL-153', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, territory: true, summary: 'A passage between two areas is narrower than the minimum corridor width.' },
  'reach.zone_partly_sealed': { code: 'VAL-154', level: 'warn', kind: 'objective', tier: 'P1', cheap: true, territory: true, summary: 'Part of a zone is cut off from Spawn.' },
  'reach.island': { code: 'VAL-155', level: 'info', kind: 'objective', tier: 'P1', cheap: true, territory: true, summary: 'A walkable island that Spawn cannot reach.' },
  'reach.thin_pocket': { code: 'VAL-156', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, territory: true, summary: 'A dead-end strip or wedge of walkable ground thinner than the minimum corridor (a sliver against the territory edge, two walls converging).' },

  // ---- zone ------------------------------------------------------------------------------------------
  'zone.sample_efficiency': { code: 'VAL-160', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, summary: 'A zone is so thin that random placement often falls back to its centroid.' },
  'zone.centroid': { code: 'VAL-161', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, territory: true, summary: 'A zone centroid (boss / work anchor) is not inside the zone or not walkable.' },
  'zone.walkable_fraction': { code: 'VAL-162', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, territory: true, summary: 'Only part of a zone is walkable.' },
  'zone.min_area': { code: 'VAL-163', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, territory: true, summary: 'A zone has little walkable area.' },
  'zone.thin': { code: 'VAL-164', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: 'A zone is thinner than 30 units everywhere (it vanishes under a 15-unit erosion).' },
  'zone.overlap': { code: 'VAL-165', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'Two zones overlap substantially.' },
  'zone.free_room': { code: 'VAL-166', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, territory: true, summary: 'A zone has no room for the expected number of monsters/nodes with spacing.' },

  // ---- cz (ground colour zones) -----------------------------------------------------------------------
  'cz.fully_shadowed': { code: 'VAL-170', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A ground colour zone is hidden under later ones.' },
  'cz.partly_shadowed': { code: 'VAL-171', level: 'info', kind: 'objective', tier: 'P2', cheap: false, summary: 'A ground colour zone is mostly hidden under later ones.' },
  'cz.unpainted_territory': { code: 'VAL-172', level: 'info', kind: 'objective', tier: 'P1', cheap: false, territory: true, summary: 'Part of the territory has no ground colour (the client default shows).' },
  'cz.sliver': { code: 'VAL-173', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: 'A ground colour zone is thinner than 10 units.' },
  'cz.edge_range': { code: 'VAL-174', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A ground colour zone or road has a feather outside 0..255, an edge outside 0..1.2, a height outside -2000..2000 or an order that is not an integer in -1000..1000, or one that is not a number: the client ignores it.' },

  // ---- decor -----------------------------------------------------------------------------------------
  'decor.type_unknown': { code: 'VAL-210', level: 'error', kind: 'objective', tier: 'P1', cheap: false, summary: 'A decor object has a type that is not in the decor registry: the map cannot be compiled.' },
  'decor.in_obstacle': { code: 'VAL-211', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A decor object stands inside an obstacle (a wall, a house, a cliff): it is hidden or floats on it.' },
  'decor.on_water': { code: 'VAL-212', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A decor object stands on water (the top ground paint under it is a water zone, or it is inside a Water obstacle).' },
  'decor.near_contract': { code: 'VAL-213', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: 'A decor object that stops walking sits on Spawn, a Home or another point, or inside a zone where monsters, nodes and NPCs are placed without a walkable test.' },
  'decor.tint_extreme': { code: 'VAL-214', level: 'info', kind: 'objective', tier: 'P2', cheap: false, summary: 'The colour of a decor object is more than a factor 2 away from the base colour of its type in a channel: the game clamps the tint.' },

  // ---- obst ------------------------------------------------------------------------------------------
  'obst.baked_stale': { code: 'VAL-180', level: 'warn', kind: 'objective', tier: 'P0', cheap: false, summary: 'The baked obstacles the client draws differ from the raw obstacles the server uses.' },
  'obst.sealed_gap': { code: 'VAL-181', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, territory: true, summary: 'A gap between two obstacles is narrower than twice the padding: open in a drawing, sealed in the navmesh.' },
  'obst.grid_noop': { code: 'VAL-182', level: 'info', kind: 'objective', tier: 'P2', cheap: false, summary: 'A grid has only floor cells or only wall cells.' },
  'obst.flags_effective': { code: 'VAL-215', level: 'info', kind: 'objective', tier: 'P2', cheap: false, summary: 'Obstacles carry passable / shootThrough, which the compiled map honours: a passable one is no wall for walking, a shoot-through one stops no shots and no sight.' },

  // ---- forest ---------------------------------------------------------------------------------------
  'forest.kind': { code: 'VAL-216', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'An obstacle polygon has a label that is almost "Forest" (forest, Forest with a space, Forests), or a rect or grid is labelled "Forest": only a polygon with exactly the kind Forest is a forest, the others are drawn as plain walls.' },
  'forest.flags': { code: 'VAL-217', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A forest is passable, shootThrough or invisible: it stops blocking walking or shots, or is not drawn (a forest is meant to block both and be drawn).' },
  'forest.thin': { code: 'VAL-218', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: 'A forest is thinner than 36 units everywhere (it vanishes under an 18-unit erosion): the game draws no trees on it.' },

  // ---- bushes (the second row of the vegetation table; no thin check: the client draws at least one bush in any area) ------------------
  'bushes.kind': { code: 'VAL-219', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'An obstacle polygon has a label that is almost "Bushes" (bushes, Bush, Bushes with a space), or a rect or grid is labelled "Bushes": only a polygon with exactly the kind Bushes is a thicket, the others are drawn as plain walls that block.' },
  'bushes.flags': { code: 'VAL-220', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A Bushes polygon is not passable or not shootThrough (it blocks walking or shots like a wall), or is invisible (it is not drawn): a thicket is meant to be walked and shot through and to be drawn.' },


  // ---- look (the parchment look: drawn masses, heights, holes; every check runs on every map: a map without a `look` is parchment; VAL-241 look.missing_look is retired, its number is not reused) ---------
  'look.height_range': { code: 'VAL-230', level: 'error', kind: 'objective', tier: 'P1', cheap: false, summary: `heightCm is not a whole number 1 to ${MAX_HEIGHT_CM}, or sits on a Hole.` },
  'look.depth_range': { code: 'VAL-231', level: 'error', kind: 'objective', tier: 'P1', cheap: false, summary: `depthCm is not a whole number ${DEPTH_RANGE.min} to ${DEPTH_RANGE.max}, or sits on a non-Hole.` },
  'look.hole_flags': { code: 'VAL-232', level: 'error', kind: 'objective', tier: 'P1', cheap: false, summary: 'A Hole is not passable (error) or not shootThrough (warn): it blocks like a wall.' },
  'look.kind_near': { code: 'VAL-233', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'An obstacle label is almost a look kind (hole, Holes, "Building ", walls).' },
  'look.color_format': { code: 'VAL-234', level: 'error', kind: 'objective', tier: 'P1', cheap: false, summary: 'The colour of a drawn mass or a Hole is not written #rrggbb.' },
  'look.color_missing': { code: 'VAL-235', level: 'info', kind: 'objective', tier: 'P2', cheap: false, summary: 'A ground-level room, yard or recess Hole has no colour: nothing is filled.' },
  'look.hole_over_blocker': { code: 'VAL-236', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, territory: true, summary: `A colourless ground-level Hole lies over movement blockers (> ${Math.round(LOOK_HOLE_BLOCKER_FRACTION * 100)}%): the picture opens a closed wall.` },
  'look.door_no_mass': { code: 'VAL-237', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, summary: 'A door, room or recess Hole overlaps no drawn mass: it cuts nothing.' },
  'look.door_wall': { code: 'VAL-238', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: `A door Hole is narrower than its wall, or leaves under ${LOOK_DOOR_SIDE_WALL} units of wall on a side.` },
  'look.mass_mismatch': { code: 'VAL-239', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, territory: true, summary: `Drawn buildings and walls differ from their collision by over ${LOOK_MASS_TOLERANCE} units.` },
  'look.vertex_budget': { code: 'VAL-240', level: 'error', kind: 'objective', tier: 'P1', cheap: false, summary: `A drawn mass or Hole has more than ${VERTEX_LIMIT} vertices.` },
  'look.decor_on_mass': { code: 'VAL-242', level: 'info', kind: 'objective', tier: 'P2', cheap: false, summary: 'A decor object stands inside a drawn mass (a roof is drawn over it).' },

  // ---- road ------------------------------------------------------------------------------------------
  'road.crosses_obstacle': { code: 'VAL-184', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, territory: true, summary: 'A road centre line runs through obstacles (a wall, a cliff, a water barrier): the road is drawn across something the player cannot cross.' },

  'road.edge_in_obstacle': { code: 'VAL-243', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, territory: true, summary: 'The body of a road (its width, not only its centre line) lies over what blocks walking: a wall, a rock, a forest or a lake barrier. The road.repel op moves it off.' },
  'road.dead_end': { code: 'VAL-186', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, territory: true, summary: 'An end of a road joins no other road, no road area, no doorstep of a house.add building and is not within 700 units of the territory edge: the road leads nowhere.' },
  'road.entrance_unreached': { code: 'VAL-185', level: 'warn', kind: 'heuristic', tier: 'P1', cheap: false, summary: 'A building made by house.add has a road or a road area within 300 units, but none reaches its doorstep (within half the road width + 60): the way to the door is missing.' },

  // ---- lint (opt-in, heuristic, info) ------------------------------------------------------------------
  'lint.cover_ratio': { code: 'VAL-190', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, territory: true, summary: 'Obstacle cover of the territory is very low or very high.' },
  'lint.empty_blob': { code: 'VAL-191', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, territory: true, summary: 'A very large empty circle of walkable ground.' },
  'lint.size_variety': { code: 'VAL-192', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, summary: 'Obstacles are all about the same size.' },
  'lint.rotation_variety': { code: 'VAL-193', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, summary: 'All rectangles are axis-aligned (grid-like).' },
  'lint.regularity': { code: 'VAL-194', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, summary: 'Obstacle centres are mechanically evenly spaced.' },
  'lint.symmetry': { code: 'VAL-195', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, territory: true, summary: 'The layout is (nearly) mirror or point symmetric.' },
  'lint.zone_shape_variety': { code: 'VAL-196', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, summary: 'All zones have the same compactness.' },
  'lint.palette': { code: 'VAL-197', level: 'info', kind: 'heuristic', tier: 'P2', cheap: false, lint: true, summary: 'Very few or very many ground colours.' },

  // ---- contract (opt-in: --config <server config dir>) -----------------------------------------------
  'contract.config_unreadable': { code: 'VAL-064', level: 'error', kind: 'objective', tier: 'P1', cheap: false, config: true, summary: 'A server config file could not be read.' },
  'contract.zone_ref_missing': { code: 'VAL-060', level: 'error', kind: 'objective', tier: 'P1', cheap: false, config: true, summary: 'A spawner/resource/trigger row references a zone this map does not have.' },
  'contract.work_zone_missing': { code: 'VAL-061', level: 'error', kind: 'objective', tier: 'P1', cheap: false, config: true, summary: 'An NPC job work zone is missing (the server throws at startup).' },
  'contract.spawn_point_missing': { code: 'VAL-062', level: 'error', kind: 'objective', tier: 'P1', cheap: false, config: true, summary: 'An NPC SpawnPoint is missing (the server throws at startup).' },
  'contract.point_ref_missing': { code: 'VAL-063', level: 'error', kind: 'objective', tier: 'P1', cheap: false, config: true, summary: 'A point-shaped trigger/fixture references a point this map does not have.' },
  'contract.npc_home_missing': { code: 'VAL-200', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, config: true, summary: 'A Civilian/Merchant has no SpawnPoint and no "<Name> Home" point (it falls back to Spawn).' },
  'contract.unused_zone': { code: 'VAL-201', level: 'info', kind: 'objective', tier: 'P2', cheap: false, config: true, summary: 'A zone is not referenced by any config row.' },
  'contract.orphan_home': { code: 'VAL-202', level: 'info', kind: 'objective', tier: 'P2', cheap: false, config: true, summary: 'A "<X> Home" point has no NPC named X in the config.' },
};

/** The code used when a check itself crashes (a bug or data the check cannot digest). */
export const CHECK_CRASH_CODE = 'VAL-099';

/**
 * Warnings that `--strict` turns into blocking errors: unreachable / unwalkable points, sealed or too narrow passages
 * and gaps, stale baked obstacles (decision "strictness").
 */
export const STRICT_PROMOTED = Object.freeze([
  'reach.point_unreachable',
  'reach.point_unwalkable',
  'reach.zone_unreachable',
  'reach.narrow_passage',
  'obst.sealed_gap',
  'obst.baked_stale',
  'look.hole_flags',
  'look.mass_mismatch',
]);

registerCodes({
  ...Object.fromEntries(Object.entries(CHECKS).map(([id, meta]) => [meta.code, { level: meta.level, summary: `${id}: ${meta.summary}` }])),
  [CHECK_CRASH_CODE]: { level: 'error', summary: 'A validation check failed to run (a bug in the check, or data it cannot digest).' },
});

/** Check id -> diagnostic code. @param {string} id */
export function codeOf(id) {
  const meta = CHECKS[id];
  if (!meta) throw new Error(`unknown validation check id "${id}"`);
  return meta.code;
}
