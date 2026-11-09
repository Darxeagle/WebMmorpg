// Free-form named "locations" the author sketches onto the Locations tab's Voronoi field (see
// voronoi.js) by assigning them to cells — NOT tied to the real shared/maps/<mapId> folders, just
// placeholder world-map regions. Persisted via WorldLayoutIO so cell assignments survive an editor
// reload (see LocationsController, which owns the live instance of this + the Voronoi field it's
// painted onto).

// Per-type default-factory registry for setZoneType below (Round 3 added a 4th real type, 'glade'; this
// pass — see the map-editor world-layout-options brief — generalizes glade's own "options -> generator ->
// baked POI-list output" pattern onto farmland/pasture/plain too, so 4 of the 5 factories below now share
// the identical `pois` shape): each entry builds ONLY the type-specific fields for a zone record of that
// type from the caller's `options` — setZoneType itself still owns the common `type` + biome wrapping
// around whatever a factory returns (see there). Adding a future zone type is one new registry entry,
// never another branch in setZoneType's own body.
//
// `pois` (glade/farmland/pasture/plain — see POIS_ZONE_TYPES below) is the author's own editable list of
// `{ id, x, y, size, poiType, template }` records (see InspectorView's zone-list form /
// LocationsController._regenerateZoneList) — every one of these factories only ever supplies the DEFAULT
// empty list for a freshly-typed cell; editing an existing list goes through setZonePois below, not back
// through setZoneType (which would otherwise treat every list edit as a fresh "type change"). City stays
// out of this list — its options storage/generator are structurally different (wall/plaza/house-based)
// and are a later pass's own job.
//
// `ownerCellIndex` (farmland/pasture only) is a wholly separate, manually-authored "which city cell
// claims this territory" relationship (see setOwnerCellIndex) — never auto-filled, and never itself a
// generation option.
//
// City's own options (this pass — see the map-editor world-layout-options brief) used to live only on
// the baked MapModel group's `cityParams` field (see cityGenerator.js), the one remaining place a
// generator's options weren't in this sidecar — now they are, same as every other type here. Every field
// cityGenerator.generateCity's own `params` accepts (see its header) beyond the pre-existing name/tier/
// population — `wallDistances`/`wallThickness`/`wallColor`/`gateEdges`/`gateWidth`/`towers`/`houseCount`/
// `houseDistance`/`houseSize`/`plazaSize`/`plazaColor`/`plazaPavementColor`/`outskirtsColor`/`buildings`
// — is deliberately left OUT of the stored record entirely when not given (see CITY_OPTION_FIELDS below),
// rather than pre-filled with a second copy of cityGenerator.js's own DEFAULT_* constants: this way there
// is exactly one place (cityGenerator.js itself) that owns what an absent field defaults to, and this
// factory can never drift out of sync with it. name/tier/population keep their own pre-existing defaults
// (see below) since regenerateCity's real options never bypass them the way the other fields do (a fresh,
// never-regenerated city cell still shows a sensible name).
const CITY_OPTION_FIELDS = [
  'wallDistances', 'wallThickness', 'wallColor', 'gateEdges', 'gateWidth', 'towers',
  'houseCount', 'houseDistance', 'houseSize', 'plazaSize', 'plazaColor', 'plazaPavementColor',
  'outskirtsColor', 'buildings',
];

function cityFactory(options) {
  const city = { name: options.name ?? 'City', tier: options.tier ?? 1, population: options.population ?? 0 };
  for (const field of CITY_OPTION_FIELDS) {
    if (options[field] !== undefined) city[field] = options[field];
  }
  return { city };
}

const ZONE_TYPE_FACTORIES = {
  city: cityFactory,
  farmland: (options) => ({ ownerCellIndex: options.ownerCellIndex ?? null, pois: options.pois ?? [] }),
  pasture: (options) => ({ ownerCellIndex: options.ownerCellIndex ?? null, pois: options.pois ?? [] }),
  glade: (options) => ({ pois: options.pois ?? [] }),
  plain: (options) => ({ pois: options.pois ?? [] }),
};

// Every zone type whose record carries a `pois` list (see ZONE_TYPE_FACTORIES above) — the set
// setZonePois is willing to write onto. 'city' deliberately stays out (its own, structurally different
// options are a later pass's job, not a POI list).
const POIS_ZONE_TYPES = ['glade', 'farmland', 'pasture', 'plain'];

export class WorldLayoutModel {
  constructor() {
    // Must match whatever seed the field was built with (see LocationsController.getField) — the
    // Voronoi field's cell *order* is a deterministic function of (cellSize, seed), and `assignments`
    // below keys off that order, so this has to travel with the assignments it indexes.
    this.seed = 1;
    // The field's own scale (average cell size, world units) and center (always the origin) — used to
    // live entirely on whichever map happened to be loaded (map.width/map.height), which was backwards:
    // the field is the whole world, not a property of one map. Now it's the world layer's own setting,
    // independent of any specific map — see voronoi.js's buildVoronoiField.
    this.cellSize = 4000;
    this.locations = []; // { id, name }
    this.assignments = {}; // cell index (within the current field's `cells` array) -> location id
    // Sparse cell index -> ZoneRecord map, ORTHOGONAL to `assignments`/`locations` above — a location
    // grouping and a cell's zone-kind are independent concerns: two cells sharing one location can
    // carry totally different kinds (or none at all), and a zone-kind cell need not belong to any
    // location. An ABSENT key is the true "nothing here" state — no type, no biome — matches today's
    // behavior exactly for every cell nothing here ever touches. 'plain' is a REAL, generator-backed
    // type distinct from that absent state (this pass — see ZONE_TYPE_FACTORIES above): a cell
    // explicitly typed 'plain' is a genuine record with its own `pois` list, just like 'glade' — it
    // simply carries no fence/border/ownership concept of its own, unlike farmland/pasture. `type`
    // (city/farmland/pasture/glade/plain — see setZoneType) and `biome` (a free-form, currently-cosmetic
    // string tag — see setZoneBiome) are themselves independent of each other: changing one never
    // touches the other. Biome has no fixed vocabulary yet and nothing reads or acts on it beyond
    // storing/round-tripping it — farmland/pasture's own type-vs-biome status is explicitly undecided/
    // backlog, not something to infer here. ZoneRecord shapes:
    //   { type: 'city', city: { name, tier, population, wallDistances?, wallThickness?, wallColor?,
    //     gateEdges?, gateWidth?, towers?, houseCount?, houseDistance?, houseSize?, plazaSize?,
    //     plazaColor?, plazaPavementColor?, outskirtsColor?, buildings? }, biome? } — every field past
    //     population is OPTIONAL (see CITY_OPTION_FIELDS above) and, when absent, cityGenerator.js's own
    //     DEFAULT_* constants apply at generation time; `buildings` (this pass) is a plain
    //     {slotName: count} map of named building-slot vocabulary — see cityGenerator.js's own header
    //   { type: 'farmland' | 'pasture', ownerCellIndex: number | null, pois: [{ id, x, y, size, poiType, template }, ...], biome? }
    //   { type: 'glade' | 'plain', pois: [{ id, x, y, size, poiType, template }, ...], biome? }
    //   { biome } // untyped cell carrying only a biome tag — no UI sets this yet, but it round-trips
    this.zones = {};
  }

  static fromJSON(json) {
    const m = new WorldLayoutModel();
    m.seed = json.seed ?? m.seed;
    m.cellSize = json.cellSize ?? m.cellSize;
    m.locations = json.locations ?? [];
    m.assignments = { ...(json.assignments ?? {}) };
    m.zones = {};
    for (const [cellIndex, zone] of Object.entries(json.zones ?? {})) {
      if (!zone) continue;
      // Migration shim for a save from before the type/biome split: the old shape only ever had `kind`
      // (see this module's git history) — this is a dev-only sidecar file (see WorldLayoutIO's header
      // comment), so a one-time reshape on load is all the back-compat this needs, no dual-read forever.
      if (zone.type === undefined && zone.kind !== undefined) {
        const { kind, ...rest } = zone;
        m.zones[cellIndex] = { type: kind, ...rest };
      } else {
        m.zones[cellIndex] = zone;
      }
    }
    return m;
  }

  toJSON() {
    return { seed: this.seed, cellSize: this.cellSize, locations: this.locations, assignments: this.assignments, zones: this.zones };
  }

  addLocation(name) {
    const location = { id: crypto.randomUUID(), name };
    this.locations.push(location);
    return location;
  }

  renameLocation(id, name) {
    const location = this.locationById(id);
    if (location) location.name = name;
  }

  // Also clears every cell assigned to this location — otherwise a deleted location's id would keep
  // "ghosting" in `assignments`, unrenderable (nothing to look its name/color up from) and unremovable
  // from the list it no longer appears in.
  removeLocation(id) {
    this.locations = this.locations.filter((l) => l.id !== id);
    for (const cellIndex of Object.keys(this.assignments)) {
      if (this.assignments[cellIndex] === id) delete this.assignments[cellIndex];
    }
  }

  assignCell(cellIndex, locationId) {
    this.assignments[cellIndex] = locationId;
  }

  // Convenience for assigning a whole batch of cells to the same location in one call (e.g.
  // LocationsController.createLocationFromSelection assigning every cell in a multi-selection) — a
  // plain loop over assignCell, nothing more.
  assignCells(cellIndexes, locationId) {
    for (const cellIndex of cellIndexes) this.assignCell(cellIndex, locationId);
  }

  unassignCell(cellIndex) {
    delete this.assignments[cellIndex];
  }

  locationIdForCell(cellIndex) {
    return this.assignments[cellIndex] ?? null;
  }

  locationById(id) {
    return this.locations.find((l) => l.id === id) ?? null;
  }

  // ---- zone type/biome — orthogonal to locations/assignments above ----

  zoneForCell(cellIndex) {
    return this.zones[cellIndex] ?? null;
  }

  // Clears EVERYTHING about a cell's zone record — type-specific fields (city info / ownerCellIndex)
  // AND biome — and nulls `ownerCellIndex` on every farmland/pasture zone currently pointing at
  // `cellIndex` as their owning city, so clearing (or re-typing away from) a city never leaves those
  // zones "ghosting" a reference to a cell that's no longer a city (same cleanup discipline
  // removeLocation above already applies to assignments pointing at a deleted location). For a
  // type-only reset that preserves an existing biome tag, see setZoneType.
  clearZone(cellIndex) {
    delete this.zones[cellIndex];
    this._clearOwnerPointersTo(cellIndex);
  }

  _clearOwnerPointersTo(cellIndex) {
    const index = Number(cellIndex);
    for (const key of Object.keys(this.zones)) {
      const zone = this.zones[key];
      if ((zone.type === 'farmland' || zone.type === 'pasture') && zone.ownerCellIndex === index) {
        zone.ownerCellIndex = null;
      }
    }
  }

  // type: 'city' (options: {name, tier, population}), 'farmland'/'pasture' (options: {ownerCellIndex,
  // pois}), 'glade'/'plain' (options: {pois}), or any type string with no ZONE_TYPE_FACTORIES entry
  // (including null/undefined, or an unrecognized value) to just clear the cell's type back to the true
  // untyped state (see this module's header — an absent `zones[cellIndex]` entry). 'plain' is now a
  // real, generator-backed type like every other entry in ZONE_TYPE_FACTORIES, NOT a synonym for
  // clearing — don't confuse the two. Any existing biome tag survives a type change untouched — type and
  // biome are independent properties of the same record (see this module's header), so re-typing a cell
  // must never silently blank out an unrelated biome tag someone already set. Type-specific fields come
  // from ZONE_TYPE_FACTORIES above — this method only owns the common "clear old record, wrap the
  // factory's fields with {type, ...biome}" shape every real type shares.
  setZoneType(cellIndex, type, options = {}) {
    const biome = this.zones[cellIndex]?.biome;
    this.clearZone(cellIndex);
    const factory = ZONE_TYPE_FACTORIES[type];
    if (factory) {
      this.zones[cellIndex] = { type, ...factory(options), ...(biome !== undefined ? { biome } : {}) };
    } else if (biome !== undefined) {
      this.zones[cellIndex] = { biome };
    }
  }

  // Sets (or, given a falsy value, clears) just the biome tag — independent of whatever type (if any)
  // the cell currently carries. No fixed vocabulary: any non-empty string is accepted verbatim (see
  // this module's header). Clearing a cell's only content (no type, no biome left) drops its zones
  // entry entirely, keeping the sparse map tidy — same "don't persist an all-default record" discipline
  // this repo already applies to JSON tables generally.
  setZoneBiome(cellIndex, biome) {
    const trimmed = typeof biome === 'string' ? biome.trim() : biome;
    const existing = this.zones[cellIndex];
    if (!trimmed) {
      if (!existing || existing.biome === undefined) return;
      const { biome: _drop, ...rest } = existing;
      if (Object.keys(rest).length === 0) delete this.zones[cellIndex];
      else this.zones[cellIndex] = rest;
      return;
    }
    this.zones[cellIndex] = { ...(existing ?? {}), biome: trimmed };
  }

  // Updates just the POI list on an already-typed cell of one of the POIS_ZONE_TYPES (glade/farmland/
  // pasture/plain) — a lighter-weight sibling to setZoneType (which would treat every edit as a fresh
  // "type change", resetting anything else setZoneType doesn't know to carry forward) — used by
  // LocationsController._regenerateZoneList each time an author commits an edited POI list from
  // InspectorView's zone-list form. No-ops on a cell that isn't (or is no longer) one of these types —
  // nothing sensible to attach a POI list to otherwise. Generalized this pass from the original
  // glade-only setGladePois — the body never needed glade-specific logic, just the right type guard.
  setZonePois(cellIndex, pois) {
    const zone = this.zones[cellIndex];
    if (!zone || !POIS_ZONE_TYPES.includes(zone.type)) return;
    zone.pois = pois;
  }

  // Sets (or, given a nullish value, clears) the farmland/pasture "which city cell claims this
  // territory" relationship — see InspectorView's owner picker (LocationsController.setZoneOwner). A
  // manually-authored pointer only, never auto-filled to the nearest city, and never itself a generation
  // option (unlike `pois` above) — see this module's header. No-ops on a cell that isn't (or is no
  // longer) farmland/pasture-typed.
  setOwnerCellIndex(cellIndex, ownerCellIndex) {
    const zone = this.zones[cellIndex];
    if (!zone || (zone.type !== 'farmland' && zone.type !== 'pasture')) return;
    zone.ownerCellIndex = ownerCellIndex ?? null;
  }

  // City's own equivalent of setZonePois above — wholesale-replaces the cell's stored options with
  // `params` (same "simple replace, not a merge" contract as setZonePois' own `zone.pois = pois`), used
  // by LocationsController.regenerateCity each time an author commits the city form (see there) — this
  // is now the durable, authored source of truth InspectorView's city form reads back to pre-fill
  // itself, in place of the old group.cityParams (still stamped by cityGenerator.js itself, but only as
  // a denormalized, display-only copy — see cityGenerator.generateCity's own header). No-ops on a cell
  // that isn't (or is no longer) city-typed.
  setCityParams(cellIndex, params) {
    const zone = this.zones[cellIndex];
    if (!zone || zone.type !== 'city') return;
    zone.city = params;
  }
}
