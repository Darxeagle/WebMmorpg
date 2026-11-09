// Map size limits: ONE place for the settled decision "warn > 250 vertices per shape, > 1500
// obstacles per map" (DECISIONS.md, ops round). The ops guards (OPS-106 / OPS-110) and the validation checks
// (VAL-112 geom.vertex_count, VAL-107 schema.limits) both read these numbers, so they can never disagree.

/** A shape with more vertices than this is flagged. */
export const VERTEX_LIMIT = 250;
/** The vertex budget of one GENERATED piece (a wall, a paint band, a shape type's outline): under VERTEX_LIMIT so that whole-number rounding and repair cannot push it over. */
export const PIECE_VERTICES = 240;
/** More obstacle shapes (rects, polygons, grids) than this per map is flagged: the server unions all of them at startup. */
export const OBSTACLE_LIMIT = 1500;

/** More decor objects than this per map is an error (the client draws no decor any more, but the map file and every tool pass over them): validation schema.limits, OPS-110. */
export const DECOR_LIMIT = 1500;
/** More decor objects than this per map is a warning. */
export const DECOR_WARN = 1200;
/** More decor objects whose footprint stops walking than this per map is a warning: every one is a hole in the navmesh the server triangulates at startup. */
export const BLOCKING_DECOR_WARN = 300;

/** A zone with less walkable area than this is flagged by the validator (zone.min_area), and camp.place never makes a camp smaller. */
export const MIN_ZONE_AREA = 40000;

/** The minimum corridor width between obstacles in authored units (decision: 75): validation `--min-corridor` default and `ctx.minCorridor` of the ops. */
export const MIN_CORRIDOR = 75;

/** look.mass_mismatch: the drawn union and the collision union of the walls/buildings may differ by this many units (a distance, not an area) before it is reported. */
export const LOOK_MASS_TOLERANCE = 24;
/** look.door_wall: a door Hole must leave at least this many units of wall on each side of it. */
export const LOOK_DOOR_SIDE_WALL = 40;
/** look.hole_over_blocker: share of an opening Hole's area inside the movement blockers above which the drawing opens a wall the collision keeps closed. */
export const LOOK_HOLE_BLOCKER_FRACTION = 0.2;

/** A colour-zone piece thinner than this everywhere (nothing of it survives an erosion by half of it) is a sliver: validation reports it (cz.sliver) and the paint ops drop it. */
export const SLIVER_WIDTH = 10;

/** A road within this many units of a doorstep (its edge to the door) is "near": road.entrance_unreached expects it to reach the door, and house.road does not lead farther than this (its `reach`). A door with no road this close needs none. */
export const DOOR_ROAD_REACH = 300;

/** The paint-order tie-breaker (`zoneOrder`) roads and road areas get when none is given: one above the ground (0), so a road lies on the ground wash whatever the order of the ops, and merges with the other roads (owner 2026-10-27). */
export const ROAD_ZONE_ORDER = 1;
