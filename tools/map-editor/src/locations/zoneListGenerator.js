// Procedural zone-list POI generator (Gameplay tab, driven by a glade/farmland/pasture/plain cell's
// Inspector form — see InspectorView's zone-list form / LocationsController._regenerateZoneList).
// Anchored to one Voronoi cell already tagged with one of these 4 POI-list-bearing types via the
// world-layer (see WorldLayoutModel.zoneForCell / its POIS_ZONE_TYPES) — unlike cityGenerator.js, this
// module needs no cell geometry at all (no wall/site math), just the cell's own POI list, so it stays a
// plain, independently-testable function of (map, cellIndex, pois, cellField, defaultName).
//
// The model (originally Glade's own — Round 3's Points-of-Interest round — generalized this pass to
// farmland/pasture/plain too, see the map-editor world-layout-options brief): all 4 types share the
// IDENTICAL `{ id, x, y, size, poiType, template }` list shape and stamping loop; only each type's own
// group backref field (gladeCellIndex/farmlandCellIndex/pastureCellIndex/plainCellIndex) and default
// group name differ — see generateZoneList's own parameters and the thin per-type wrappers below.
//   - A cell's `pois` list is authored directly in InspectorView's zone-list form — it is ITSELF the
//     generator's whole input, same as every one of cityGenerator's own params now (see that module's
//     header). There is nothing durable to preserve: every generated shape is deleted and rebuilt fresh
//     from `pois` every run.
//   - Each POI becomes one ordinary MapModel shape: a `zone` (kind: `poiType`) when `size > 0`, or a
//     plain `point` (kind: `poiType`) when it's position-only (size 0/absent). `template` (when given)
//     rides onto the generated shape's own `name` alongside `poiType`, purely for identifiability in the
//     tree (see shapeLabel.js) — neither field is validated or cross-referenced against any production
//     schema (see this round's brief: free-form text for a LATER human to hand-match).
//   - Every generated shape is tagged with `cellIndex` (same membership every other Gameplay shape
//     gets — see ToolController._stampCellIndex) AND grouped into one MapModel.groups entry (the same
//     generic "select several shapes, treat them as one unit" primitive City's own wall/house/plaza
//     pieces use — see MapModel.addGroup), so one cell's whole POI set moves/deletes together. The
//     association between a group and "which cell it belongs to" is tracked via the type's own backref
//     field (e.g. `group.gladeCellIndex`) — an inert extra field, same lightweight idiom as
//     cityCellIndex, and deliberately a DISTINCT field per type (not one shared field) so each type's own
//     group stays unambiguous without an extra zone-type lookup — mirrors GameplayTreeAdapter.js's
//     GENERATOR_TYPES table, which already keys city/glade the same way.

import { resetGeneratorGroup } from '../model/groupSnapshot.js';

export const DEFAULT_POI_TYPE = 'PointOfInterest';

/** A square footprint of side `size` centered on (x,y) — the same "plain flat shape, no texture/pattern
 * concept" vocabulary this codebase's other generated zones (e.g. cityGenerator's Plaza) already use. */
export function poiFootprint(x, y, size) {
  const half = Math.max(1, Math.round(size / 2));
  return [
    { x: x - half, y: y - half },
    { x: x + half, y: y - half },
    { x: x + half, y: y + half },
    { x: x - half, y: y + half },
  ];
}

/**
 * Generates (first run) or regenerates (subsequent runs) one cell's POI shapes for `cellIndex` from
 * `pois`, tagging the owning group with `cellField` (e.g. 'gladeCellIndex') and naming it `defaultName`
 * on first creation only (see resetGeneratorGroup — an existing group keeps its own name). Every
 * previously-generated shape is deleted first (see this module's header — there is no durable content to
 * preserve), then rebuilt fresh from the given list. Always returns the group (even with an empty `pois`
 * list, which just yields a group with no members yet) — unlike generateCity, there's no cell geometry
 * to validate, so this never returns null.
 *
 * Shared body behind generateGlade/generateFarmland/generatePasture/generatePlain below — see this
 * module's header for why these 4 types are one implementation, not 4 near-duplicate ones.
 */
export function generateZoneList(map, cellIndex, pois, cellField, defaultName) {
  // Shared with cityGenerator.generateCity's identical reset — see groupSnapshot.js's
  // resetGeneratorGroup.
  const group = resetGeneratorGroup(map, cellField, cellIndex, defaultName);

  const memberIds = [];
  for (const poi of pois) {
    const poiType = poi.poiType || DEFAULT_POI_TYPE;
    const label = poi.template || poiType;
    const shape = poi.size > 0 ? map.addZone(poiFootprint(poi.x, poi.y, poi.size), label, poiType) : map.addPoint({ x: poi.x, y: poi.y }, label, poiType);
    shape.cellIndex = cellIndex;
    memberIds.push(shape.id);
  }

  map.setGroupMembers(group.id, memberIds);
  return group;
}

// Thin per-type wrappers around the one shared generateZoneList body above — call-site clarity (and,
// for generateGlade, backward compatibility with its pre-existing callers/tests). Each fixes its own
// backref field name/default group name; see this module's header for why those two are the ONLY things
// that differ between the 4 types.
export function generateGlade(map, cellIndex, pois = []) {
  return generateZoneList(map, cellIndex, pois, 'gladeCellIndex', 'Glade');
}

export function generateFarmland(map, cellIndex, pois = []) {
  return generateZoneList(map, cellIndex, pois, 'farmlandCellIndex', 'Farmland');
}

export function generatePasture(map, cellIndex, pois = []) {
  return generateZoneList(map, cellIndex, pois, 'pastureCellIndex', 'Pasture');
}

export function generatePlain(map, cellIndex, pois = []) {
  return generateZoneList(map, cellIndex, pois, 'plainCellIndex', 'Plain');
}
