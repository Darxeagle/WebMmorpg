import { buildVoronoiField } from './voronoi.js';
import { computeCellAdjacency, computeRoads } from './worldGraph.js';
import { pointInPolygon } from '../navmesh/geometry.js';
import { WorldLayoutModel } from './WorldLayoutModel.js';
import { WorldLayoutIO } from './WorldLayoutIO.js';
import { generateCity } from './cityGenerator.js';
import { generateGlade, generateFarmland, generatePasture, generatePlain } from './zoneListGenerator.js';
import { snapshotGroupMembers, restoreGroupSnapshot } from '../model/groupSnapshot.js';
import { GENERATOR_TYPES } from '../view/GameplayTreeAdapter.js';

const ZONE_TYPE_COLORS = { plain: '#6bcf4f', city: '#ffb347', farmland: '#c9a227', pasture: '#7ec850', glade: '#59c9c6' };

// Type -> generator-function lookup behind _regenerateZoneList/reroll below — every one of these 4
// types shares the identical options->generator->baked-POI-list pattern (see zoneListGenerator.js's own
// header), so this table plus GENERATOR_TYPES' own groupCellField is all that's needed to drive all 4
// generically. City stays out (its own, structurally different generator/options are a later pass's
// job — see generateCity's own separate call sites below, untouched).
const ZONE_LIST_GENERATORS = { glade: generateGlade, farmland: generateFarmland, pasture: generatePasture, plain: generatePlain };

const UNDO_STACK_LIMIT = 50;

// Discriminator tag for the auto-generated per-cell "territory" ground tint (see
// regenerateCellColorZone) — distinguishes it from any hand-drawn colorZone the author might also place
// in the same cell, so regeneration can find-and-replace ONLY this one, never colliding with authored
// content. Same "inert extra tag field" idiom as colorZone.road/rect.kind elsewhere in this codebase.
const CELL_TERRITORY_KIND = 'CellTerritory';

// Owns everything the Locations tab needs beyond plain rendering: the (cached) Voronoi field, the
// free-form WorldLayoutModel painted onto it, which location is the current "active" one for
// Gameplay/Visual gating, and the current multi-cell selection an author builds up by clicking (see
// selectCell) to bulk-edit cell type/biome or spin off into a new location (see
// createLocationFromSelection). Kept alongside — not folded into — ToolController/MapModel:
// Gameplay/Visual edit MapModel's own gameplay objects, but this tab's objects (named regions painted
// onto Voronoi cells) are a wholly separate, non-gameplay concept with their own persistence (see
// WorldLayoutIO) and now its own undo stack (see undo() below — deliberately decoupled from
// ToolController's own, per this round's product brief: two small stacks, not one merged chronological
// one, since the two tabs' edits are unrelated enough that interleaving them in one LIFO order would be
// more confusing than helpful).
//
// `confirmFn`/`promptFn` are injected (defaulting to the real browser dialogs) purely so this stays
// unit-testable without a DOM — see tests/LocationsController.test.js.
export class LocationsController {
  constructor(onChange, { confirmFn, promptFn, io } = {}) {
    this.onChange = onChange ?? (() => {});
    this._confirm = confirmFn ?? ((msg) => confirm(msg));
    this._prompt = promptFn ?? ((msg, def) => prompt(msg, def));
    this._io = io ?? WorldLayoutIO;
    this.worldLayout = new WorldLayoutModel();
    this.activeLocationId = null;
    // Click-to-select multi-selection of Voronoi cell indexes (see selectCell/handleCanvasClick) — this
    // tab's own selection concept, wholly separate from `activeLocationId` above (which cells gate
    // Gameplay/Visual editing, untouched by this round) and from ToolController's own selectedId
    // (Locations has nothing of MapModel's to select — see ToolController's header comment). A plain
    // click replaces the selection; Shift/Ctrl+click toggles membership — see selectCell.
    this.selectedCellIndexes = new Set();
    this._fieldCacheKey = null;
    this._field = null;
    this._adjacencyCacheField = null;
    this._adjacency = null;
    this._roadsCacheField = null;
    this._roadsCacheRevision = -1;
    this._roads = null;
    this._zonesRevision = 0; // bumped on every zones mutation — see getRoads' cache key
    this._undoStack = []; // { type: 'cellProperty'|'cityRegenerate'|'zoneListRegenerate', ... } — see undo(), most-recent last, mirrors ToolController's own _pushUndo/undo()/_undoStack pattern but kept on its own stack (see this class's header)
  }

  async start() {
    const loaded = await this._io.loadDefault();
    if (loaded) this.worldLayout = loaded;
    this._zonesRevision++; // a freshly-loaded (or freshly-default) worldLayout's zones can't be assumed unchanged from whatever getRoads last cached
    this.onChange();
  }

  // Rebuilt only when the world layer's own cellSize or seed change — not on every render/click
  // (buildVoronoiField is a pure function of those two, so anything else would be wasted work for an
  // identical result — see voronoi.js). `map` is no longer read for this (the field is independent of
  // any specific loaded map — see voronoi.js's own header) but the parameter stays for now since every
  // caller already threads a live `map` through for other reasons on the same call chain.
  getField(map) {
    const key = `${this.worldLayout.cellSize}:${this.worldLayout.seed}`;
    if (this._fieldCacheKey !== key) {
      this._fieldCacheKey = key;
      this._field = buildVoronoiField(this.worldLayout.cellSize, this.worldLayout.seed);
    }
    return this._field;
  }

  // Every adjacent pair of cells in the current field — see worldGraph.js's computeCellAdjacency.
  // Cached per field identity exactly like getField itself caches per (map size, seed): adjacency is a
  // pure function of the field alone, so a field that hasn't changed never needs recomputing this.
  getAdjacency(map) {
    const field = this.getField(map);
    if (this._adjacencyCacheField !== field) {
      this._adjacencyCacheField = field;
      this._adjacency = computeCellAdjacency(field);
    }
    return this._adjacency;
  }

  // The road network — see worldGraph.js's computeRoads. Pure function of (field, zones), so it's
  // cached on (field identity, zones revision): a render loop calling this every frame doesn't redo the
  // MST/shortest-path work unless a city was actually painted/repainted or the field itself rerolled.
  getRoads(map) {
    const field = this.getField(map);
    if (this._roadsCacheField !== field || this._roadsCacheRevision !== this._zonesRevision) {
      this._roadsCacheField = field;
      this._roadsCacheRevision = this._zonesRevision;
      this._roads = computeRoads(field, this.worldLayout.zones);
    }
    return this._roads;
  }

  // Rerolling only reshuffles the field's own JITTER (see voronoi.js's header) — cell index N is always
  // "ring N's own site" regardless of seed, a stable identity a reroll never disturbs (unlike the old
  // blue-noise field, where index was arbitrary discovery order and reroll had to wipe everything keyed
  // by it). So assignments/zones (both keyed by cell index) survive a reroll unchanged: a location bound
  // to cell #N stays bound to cell #N. What DOES move is the cell's own polygon shape/site position, so
  // every zoned cell's generated content (city/glade shapes, the territory tint) is rebuilt from its own
  // STORED params against the new shape — see the loop below, same params-preserving contract
  // regenerateCity/regenerateGlade already give an ordinary in-place edit, just triggered in bulk here
  // instead of one cell at a time. Hand-placed (non-generator) shapes are NOT touched — they have no
  // "params" to regenerate from, so they stay at their old absolute coordinates, which may now sit
  // slightly outside their cell's reshaped boundary (see the confirm message below).
  reroll(map) {
    const hasAssignments = Object.keys(this.worldLayout.assignments).length > 0;
    const hasZones = Object.keys(this.worldLayout.zones).length > 0;
    if ((hasAssignments || hasZones) && !this._confirm('Reroll изменит форму и позицию ячеек. Города/поляны перегенерируются под новую форму с теми же параметрами; вручную размещённые объекты останутся на старых координатах. Продолжить?')) return;

    this.worldLayout.seed += 1;
    this.selectedCellIndexes = new Set();
    this.clearUndo(); // regeneration below replaces every generated shape's id, same as any other regenerateCity/regenerateGlade run

    const field = this.getField(map); // forces a rebuild against the bumped seed
    // Every cell that could already have a territory tint drawn — not just zoned cells (`worldLayout.
    // zones` only holds cells with an EXPLICIT non-'plain' type/biome — see WorldLayoutModel's header),
    // but also assigned-but-still-'plain' cells (see createLocationFromSelection, which now generates
    // their default tint the moment a cell joins a location, same "shouldn't need an edit to appear"
    // reasoning applies here too).
    const cellIndexes = new Set([
      ...Object.keys(this.worldLayout.assignments).map(Number),
      ...Object.keys(this.worldLayout.zones).map(Number),
    ]);
    for (const cellIndex of cellIndexes) {
      const zone = this.worldLayout.zones[cellIndex];
      this.regenerateCellColorZone(map, cellIndex); // territory tint has no params of its own — always safe to redraw from the new polygon
      if (zone?.type === 'city') {
        const group = map.groups.find((g) => g.cityCellIndex === cellIndex);
        // Read from the sidecar (the real source of truth as of this pass), not group.cityParams (a
        // denormalized, display-only copy — see cityGenerator.js's own header) — mirrors the
        // ZONE_LIST_GENERATORS branch below, which has always read `zone.pois`, never a group field.
        if (group) generateCity(map, field, cellIndex, this.worldLayout.zoneForCell(cellIndex)?.city ?? {});
      } else if (zone?.type && ZONE_LIST_GENERATORS[zone.type]) {
        // glade/farmland/pasture/plain — all 4 regenerate identically: find THIS type's own group by
        // its own backref field, re-run its generator from the zone record's own `pois` (see
        // ZONE_LIST_GENERATORS above).
        const { groupCellField } = GENERATOR_TYPES[zone.type];
        const group = map.groups.find((g) => g[groupCellField] === cellIndex);
        if (group) ZONE_LIST_GENERATORS[zone.type](map, cellIndex, zone.pois ?? []);
      }
    }

    this._zonesRevision++;
    this._persist();
    this.onChange();
  }

  // Clicking the already-active location deactivates it instead of leaving it stuck selected — matches
  // how e.g. a paint tool's own color swatch usually toggles off on a second click. Purely the
  // Gameplay/Visual gating concept (see canEdit/canEditAt) — independent of selectedCellIndexes.
  setActiveLocation(id) {
    this.activeLocationId = this.activeLocationId === id ? null : id;
    this.onChange();
  }

  addLocation(name) {
    const trimmed = (name ?? '').trim();
    if (!trimmed) return;
    const location = this.worldLayout.addLocation(trimmed);
    this.activeLocationId = location.id;
    this._persist();
    this.onChange();
    return location;
  }

  // Create-only this round (see this class's header / product brief): takes the current multi-cell
  // selection, creates a brand-new named location, assigns every selected cell to it in one step, and
  // activates it — same auto-activate convenience addLocation above already gives an empty location.
  // Adding/removing cells from an EXISTING location is explicitly deferred to a later round. No-ops
  // (returns null) with a blank name or an empty selection, same guard idiom addLocation already uses
  // for a blank name.
  createLocationFromSelection(map, name) {
    const trimmed = (name ?? '').trim();
    if (!trimmed || this.selectedCellIndexes.size === 0) return null;
    const location = this.worldLayout.addLocation(trimmed);
    this.worldLayout.assignCells(this.selectedCellIndexes, location.id);
    // A freshly assigned cell has no `zones` record yet (still the implicit 'plain' default — see
    // WorldLayoutModel's header, "'plain' clears the record rather than storing type:'plain'"), and
    // regenerateCellColorZone has only ever run as a side effect of an explicit setCellType/setCellBiome
    // edit — so without this, a brand-new location's ground stayed untinted until the author happened to
    // touch the type field once (even setting it right back to 'plain') just to trigger it. Generating it
    // here means the cell's default territory tint is visible from the moment it's assigned, not after an
    // incidental edit.
    for (const cellIndex of this.selectedCellIndexes) this.regenerateCellColorZone(map, cellIndex);
    this.activeLocationId = location.id;
    this.selectedCellIndexes = new Set(); // consumed into the new location
    this._persist();
    this.onChange();
    return location;
  }

  renameLocation(id) {
    const location = this.worldLayout.locationById(id);
    if (!location) return;
    const name = this._prompt('Название локации', location.name);
    if (name === null) return; // cancelled
    const trimmed = name.trim();
    if (!trimmed) return;
    this.worldLayout.renameLocation(id, trimmed);
    this._persist();
    this.onChange();
  }

  removeLocation(id) {
    const location = this.worldLayout.locationById(id);
    if (!location) return;
    if (!this._confirm(`Удалить локацию "${location.name}"? Все назначенные ей ячейки станут свободными.`)) return;
    this.worldLayout.removeLocation(id);
    if (this.activeLocationId === id) this.activeLocationId = null;
    this._persist();
    this.onChange();
  }

  // ---- click-to-select (replaces the old click-to-paint brush — see this class's header) ----

  // Single entry point wired to ToolController.onLocationsClick (see EditorController): hit-tests which
  // Voronoi cell (if any) contains `pt` and selects it. `modifiers` mirrors the subset of a DOM
  // MouseEvent selectCell cares about — see InputController, which forwards `{shiftKey, ctrlKey}`
  // through ToolController.pointerDown unchanged. A click outside every cell is a no-op, same as a
  // click that misses everything elsewhere in this editor.
  handleCanvasClick(pt, map, modifiers = {}) {
    const field = this.getField(map);
    const cellIndex = field.cells.findIndex((cell) => cell.points.length >= 3 && pointInPolygon(pt, cell.points));
    if (cellIndex < 0) return;
    this.selectCell(cellIndex, modifiers);
  }

  // A plain click replaces the selection with just this cell (matches selecting any other shape
  // elsewhere in this editor — see ToolController's own single-selectedId idiom); Shift or Ctrl+click
  // instead toggles this cell's membership in the existing multi-selection (add if absent, remove if
  // present), the standard "modifier = add/remove from selection" convention this editor doesn't have
  // precedent for anywhere else yet (every other tab only ever selects one shape at a time), but is
  // needed here since a bulk type/biome edit or createLocationFromSelection both operate over a whole
  // group of cells at once.
  selectCell(cellIndex, { shiftKey, ctrlKey } = {}) {
    if (shiftKey || ctrlKey) {
      if (this.selectedCellIndexes.has(cellIndex)) this.selectedCellIndexes.delete(cellIndex);
      else this.selectedCellIndexes.add(cellIndex);
    } else {
      this.selectedCellIndexes = new Set([cellIndex]);
    }
    this.onChange();
  }

  clearCellSelection() {
    this.selectedCellIndexes = new Set();
    this.onChange();
  }

  // Which of the ACTIVE LOCATION's own assigned cells (if any) contains `pt` — parallel to canEditAt
  // below, but reports the specific cell index instead of a plain yes/no. Used by ToolController to
  // stamp `cellIndex` onto a newly created/moved Gameplay shape (see MapModel's rect/polygon/grid/zone/
  // point kinds) — cell MEMBERSHIP, a different question from cell EDITABILITY, but scoped the exact
  // same way (only the active location's own cells are ever candidates — a shape can't gain membership
  // in a cell it couldn't have been placed in to begin with). Returns null with no active location, or
  // when `pt` doesn't land in any of its assigned cells — the caller (ToolController) is responsible
  // for omitting the field entirely rather than writing null (see this repo's "no zero/default values
  // in persisted JSON" convention).
  cellIndexAt(map, pt) {
    if (!this.activeLocationId) return null;
    const field = this.getField(map);
    for (let i = 0; i < field.cells.length; i++) {
      const cell = field.cells[i];
      if (cell.points.length < 3) continue;
      if (this.worldLayout.locationIdForCell(i) !== this.activeLocationId) continue;
      if (pointInPolygon(pt, cell.points)) return i;
    }
    return null;
  }

  // ---- cell type/biome mutation (the API Round 2's Inspector calls for its "apply to every selected
  // cell" bulk-edit UX — see this class's header) ----

  // Sets `type` (city/farmland/pasture/glade/plain — same meaning as before the type/biome split, see
  // WorldLayoutModel's header) for one cell, undoable via this controller's own stack. Bulk editing
  // several selected cells is the CALLER's concern (loop over selectedCellIndexes calling this once
  // per cell) — not this method's: each cell's change is its own undo step, so undoing a 5-cell bulk
  // edit takes 5 undos, each cleanly reverting one cell, never a partial bulk edit frozen mid-stack.
  //
  // Round 3: also regenerates the cell's auto "territory" ground-color colorZone (see
  // regenerateCellColorZone) as part of the SAME call and the SAME undo entry — a type change and the
  // territory tint it implies are one user-visible action, not two, so one Ctrl+Z reverts both together
  // (see the `colorZoneBefore` snapshot below / undo()'s 'cellProperty' branch). `map` is a new
  // parameter this round (previously this method was WorldLayoutModel-only and needed no MapModel at
  // all) — threaded through from whichever caller already has both (see InspectorView's Locations-tab
  // bulk editor, which already holds `this.map`); WorldLayoutModel.setZoneType's own signature is
  // untouched.
  setCellType(map, cellIndex, type, options = {}) {
    const before = this._zoneSnapshot(cellIndex);
    const colorZoneBefore = this._snapshotCellTerritory(map, cellIndex);
    this.worldLayout.setZoneType(cellIndex, type, options);
    this.regenerateCellColorZone(map, cellIndex);
    this._pushUndo({ type: 'cellProperty', cellIndex, before, map, colorZoneBefore });
    this._zonesRevision++;
    this._persist();
    this.onChange();
  }

  // Sets (or clears, given a falsy value) just the biome tag for one cell — same single-cell/undoable
  // contract as setCellType, independent of it (see WorldLayoutModel.setZoneBiome). Also regenerates the
  // territory colorZone (see setCellType's own comment) — biome never changes colorForZoneType's own
  // output, so this just re-stamps the same color under a fresh id; harmless, and keeps the two mutation
  // methods' undo contracts identical rather than one combining the regen and the other not.
  setCellBiome(map, cellIndex, biome) {
    const before = this._zoneSnapshot(cellIndex);
    const colorZoneBefore = this._snapshotCellTerritory(map, cellIndex);
    this.worldLayout.setZoneBiome(cellIndex, biome);
    this.regenerateCellColorZone(map, cellIndex);
    this._pushUndo({ type: 'cellProperty', cellIndex, before, map, colorZoneBefore });
    this._persist();
    this.onChange();
  }

  _zoneSnapshot(cellIndex) {
    const zone = this.worldLayout.zoneForCell(cellIndex);
    return { type: zone?.type, biome: zone?.biome };
  }

  // ---- per-cell "territory" auto-colorzone (Round 3, point 3 — a cell's own ground tint, regenerated
  // on every type/biome edit via setCellType/setCellBiome above) ----

  // (Re)generates cellIndex's own territory ground tint: the cell's FULL polygon (not the inset
  // city-wall shape — this is the whole cell's territory), colored via colorForZoneType (the SAME
  // palette/method already coloring the World tab's own cell overlay — no second color scheme), tagged
  // with `cellIndex` (so it nests under the cell in the Gameplay tree like any other cell-owned shape,
  // see GameplayTreeAdapter) plus `zoneKind: CELL_TERRITORY_KIND` so a later regeneration can find and
  // replace ONLY this shape. Delete-then-recreate every run, same idiom cityGenerator.generateCity
  // already uses for its own generated children. No-ops (after clearing any stale territory shape) when
  // `cellIndex` doesn't resolve to a real polygon in the current field.
  regenerateCellColorZone(map, cellIndex) {
    const existing = map.colorZones.find((z) => z.zoneKind === CELL_TERRITORY_KIND && z.cellIndex === cellIndex);
    if (existing) map.removeById(existing.id);

    const field = this.getField(map);
    const cell = field.cells[cellIndex];
    if (!cell || cell.points.length < 3) return null;

    const color = this.colorForZoneType(this.worldLayout.zoneForCell(cellIndex)?.type);
    const shape = map.addColorZone(cell.points, color);
    shape.name = 'Territory';
    shape.cellIndex = cellIndex;
    shape.zoneKind = CELL_TERRITORY_KIND;
    return shape;
  }

  // Captures the cell's current territory colorZone (if any), deep-cloned + its real array index, for
  // setCellType/setCellBiome's combined undo entry (see there) — same "snapshot enough to splice back
  // exactly where it was" idiom ToolController._pushDeleteUndo already uses for an ordinary shape delete.
  _snapshotCellTerritory(map, cellIndex) {
    const index = map.colorZones.findIndex((z) => z.zoneKind === CELL_TERRITORY_KIND && z.cellIndex === cellIndex);
    if (index < 0) return null;
    return { index, shape: JSON.parse(JSON.stringify(map.colorZones[index])) };
  }

  // The inverse of _snapshotCellTerritory — removes whatever territory colorZone currently exists for
  // `cellIndex` (the one the just-undone setCellType/setCellBiome call regenerated) and, if one existed
  // before that call, splices the captured snapshot back at its original index; a `before` of null
  // (there was no territory colorZone yet, e.g. the cell had no resolvable polygon at the time) just
  // leaves it removed.
  _restoreCellTerritory(map, cellIndex, before) {
    const current = map.colorZones.find((z) => z.zoneKind === CELL_TERRITORY_KIND && z.cellIndex === cellIndex);
    if (current) map.removeById(current.id);
    if (before) map.colorZones.splice(before.index, 0, before.shape);
  }

  // ---- city regeneration (undoable wrapper around cityGenerator.generateCity — see this class's
  // header / product brief point 3) ----

  // Regenerates (or, for a cell with no city group yet, first-generates) `cellIndex`'s city — see
  // cityGenerator.generateCity's own header for the full regeneration contract (deletes+rebuilds every
  // generated shape, keeps the group's own id).
  // Undoable via this controller's own stack: snapshots the group's pre-run member shapes (same
  // {groupSnapshot, deletions} shape ToolController.deleteGroup's own undo entry uses — see undo()
  // below) before calling generateCity, so undo can splice them back exactly where they were. Reaches
  // into `map` directly (passed in, same as handleCanvasClick/getField/reroll already do — see this
  // class's header) rather than storing a `this.map` field, since LocationsController is deliberately
  // MapModel-instance-agnostic everywhere else too.
  regenerateCity(map, cellIndex, params) {
    const field = this.getField(map);
    const existingGroup = map.groups.find((g) => g.cityCellIndex === cellIndex);
    const before = existingGroup ? snapshotGroupMembers(map, existingGroup) : null;
    // Snapshotted BEFORE generateCity/setCityParams below overwrite it — this pass's own city-options
    // equivalent of _regenerateZoneList's `poisBefore` (see there), for this same undo entry to restore
    // on undo (see undo()'s 'cityRegenerate' branch).
    const paramsBefore = this.worldLayout.zoneForCell(cellIndex)?.city;

    const group = generateCity(map, field, cellIndex, params);
    // generateCity is a no-op (returns null) for a cellIndex with no real polygon (see its own header —
    // defensive, caller is expected to only ever offer real city cells) — nothing was actually mutated,
    // so there's nothing to undo either; pushing an entry here anyway would wrongly re-splice
    // `existingGroup`'s members back in on undo even though they were never removed.
    if (!group) return null;
    // Writes `params` onto the cell's own WorldLayoutModel zone record (see WorldLayoutModel.
    // setCityParams) — the durable, authored source of truth a later session's Inspector form reads
    // back to pre-fill itself, same role this already plays for the 4 zone-list types (see
    // _regenerateZoneList's own identical setZonePois call below). `group.cityParams` (set by
    // generateCity itself) stays a denormalized, display-only copy — see cityGenerator.js's own header.
    this.worldLayout.setCityParams(cellIndex, params);
    // The live `map` rides along on the entry itself (not re-derived from some stored field) since
    // undo() below is called bare, mirroring ToolController.undo()'s own no-argument signature — this
    // editor only ever has one live MapModel instance at a time, so this is safe and keeps undo()'s
    // call site (InputController) from needing to thread `map` through it just for this one case.
    this._pushUndo({ type: 'cityRegenerate', map, cellIndex, groupId: group.id, afterMemberIds: [...group.memberIds], before, paramsBefore });
    this._zonesRevision++; // worldLayout.zones was just mutated (setCityParams above) — same defensive bump _regenerateZoneList already does for its own setZonePois call
    this._persist();
    this.onChange();
    return group;
  }

  // ---- zone-list POI generation (Round 3 built this for Glade only, as regenerateGlade; this pass —
  // see the map-editor world-layout-options brief — generalizes it to farmland/pasture/plain too, since
  // all 4 types share the identical options->generator->baked-POI-list pattern. Undoable wrapper around
  // zoneListGenerator.generateZoneList (via ZONE_LIST_GENERATORS), mirrors regenerateCity's own contract
  // above) ----

  // Regenerates (or, for a cell with no group yet, first-generates) `cellIndex`'s POI shapes from
  // `pois`, for whichever of the 4 POI-list types `zoneType` names — a zone-list cell's POIs are
  // themselves the generator's whole input (authored right in InspectorView's zone-list form), so every
  // generated shape is deleted and rebuilt fresh from `pois` every run, same as every one of City's own
  // generated pieces now (see cityGenerator.js's header).
  //
  // Also writes `pois` onto the cell's own WorldLayoutModel zone record (see
  // WorldLayoutModel.setZonePois) — the durable, authored source of truth a later session's Inspector
  // form reads back to pre-fill itself, same role group.cityParams plays for City (just stored on the
  // zone record instead of the group). Folded into the SAME undo entry as the MapModel shape
  // regeneration below (see undo()'s 'zoneListRegenerate' branch) — one Ctrl+Z reverts both, same
  // "combine into one step" discipline this round's cellProperty+colorzone-regen undo (see setCellType)
  // already follows. Private — reached only through the 4 thin public wrappers right below, which keep
  // InspectorView's call sites simple (matching this file's existing public-API style) and give each
  // caller a fixed, discoverable method name instead of a raw zoneType string.
  _regenerateZoneList(map, cellIndex, zoneType, pois) {
    const { groupCellField } = GENERATOR_TYPES[zoneType];
    const generate = ZONE_LIST_GENERATORS[zoneType];
    const existingGroup = map.groups.find((g) => g[groupCellField] === cellIndex);
    const before = existingGroup ? snapshotGroupMembers(map, existingGroup) : null;
    const poisBefore = this.worldLayout.zoneForCell(cellIndex)?.pois ?? [];

    const group = generate(map, cellIndex, pois);
    this.worldLayout.setZonePois(cellIndex, pois);

    this._pushUndo({ type: 'zoneListRegenerate', zoneType, map, cellIndex, groupId: group.id, afterMemberIds: [...group.memberIds], before, poisBefore });
    this._zonesRevision++;
    this._persist();
    this.onChange();
    return group;
  }

  regenerateGlade(map, cellIndex, pois) {
    return this._regenerateZoneList(map, cellIndex, 'glade', pois);
  }

  regenerateFarmland(map, cellIndex, pois) {
    return this._regenerateZoneList(map, cellIndex, 'farmland', pois);
  }

  regeneratePasture(map, cellIndex, pois) {
    return this._regenerateZoneList(map, cellIndex, 'pasture', pois);
  }

  regeneratePlain(map, cellIndex, pois) {
    return this._regenerateZoneList(map, cellIndex, 'plain', pois);
  }

  // ---- farmland/pasture manual owner picker (this pass — see InspectorView's owner-city <select>) ----
  // `ownerCellIndex` is a pure relationship field with zero effect on generated output (see
  // WorldLayoutModel.setOwnerCellIndex's own header), so this deliberately skips the regenerate/undo
  // machinery above: a simple direct setter + persist + onChange, no undo stack entry. A lower-ceremony
  // choice made on purpose — nobody asked for undo support on this field, so this doesn't build any.
  setZoneOwner(map, cellIndex, ownerCellIndex) {
    this.worldLayout.setOwnerCellIndex(cellIndex, ownerCellIndex);
    this._persist();
    this.onChange();
  }

  // ---- this controller's own undo stack (decoupled from ToolController's — see this class's header)
  // ----

  _pushUndo(entry) {
    this._undoStack.push(entry);
    if (this._undoStack.length > UNDO_STACK_LIMIT) this._undoStack.shift();
  }

  clearUndo() {
    this._undoStack = [];
  }

  undo() {
    const entry = this._undoStack.pop();
    if (!entry) return;
    if (entry.type === 'cellProperty') {
      this._restoreZoneSnapshot(entry.cellIndex, entry.before);
      // Round 3: the same call that changed the cell's type/biome also regenerated its territory
      // colorZone (see setCellType/setCellBiome) — reverting the zone record without also reverting
      // that colorZone would leave a stale tint/id lying around after undo, so both go back together.
      this._restoreCellTerritory(entry.map, entry.cellIndex, entry.colorZoneBefore);
      this._zonesRevision++;
      this._persist();
    } else if (entry.type === 'cityRegenerate') {
      // Drop every member this run generated, then (if a city was already there before this run)
      // restore the group to its pre-run snapshot via the same shared restore groupSnapshot.js's
      // restoreGroupSnapshot uses for ToolController.deleteGroup's own undo. First-time generation (no
      // `before`) just deletes the group generateCity created, same as an ordinary deleteGroup with
      // nothing left behind. Also reverts the city options this run wrote onto the cell's own
      // WorldLayoutModel zone record (see regenerateCity's own comment) — same "combine into one undo
      // step" discipline _regenerateZoneList's own poisBefore restore already follows below.
      const map = entry.map;
      for (const id of entry.afterMemberIds) map.removeById(id);
      map.groups = map.groups.filter((g) => g.id !== entry.groupId);
      if (entry.before) restoreGroupSnapshot(map, entry.before);
      this.worldLayout.setCityParams(entry.cellIndex, entry.paramsBefore);
      this._zonesRevision++;
      this._persist();
    } else if (entry.type === 'zoneListRegenerate') {
      // Same drop-then-restore shape as cityRegenerate above, plus reverting the POI list this run
      // wrote onto the cell's own WorldLayoutModel zone record (see _regenerateZoneList's own comment)
      // — works identically for all 4 POI-list types (glade/farmland/pasture/plain), since setZonePois
      // and the removal logic above never cared which one this is; `entry.zoneType` rides along purely
      // for debuggability, not because this branch needs to branch on it.
      const map = entry.map;
      for (const id of entry.afterMemberIds) map.removeById(id);
      map.groups = map.groups.filter((g) => g.id !== entry.groupId);
      if (entry.before) restoreGroupSnapshot(map, entry.before);
      this.worldLayout.setZonePois(entry.cellIndex, entry.poisBefore);
      this._zonesRevision++;
      this._persist();
    }
    this.onChange();
  }

  // Restores a cell's zone record to a `{type, biome}` snapshot (see _zoneSnapshot/setCellType). Known
  // scope cut: a snapshot this lightweight can't carry a city's own full options (or a zone-list type's
  // own POI list) back — undoing a change that moves AWAY from 'city'/'glade'/'farmland'/'pasture'/
  // 'plain' restores a fresh default record if the cell is re-typed back to it later, not the original
  // one's details. This is no longer about WHERE the data lives — a city's real name/tier/population/
  // wall/house/etc. options live right on this same zone record's own `city` sub-object now (see
  // WorldLayoutModel's header / setCityParams, written via regenerateCity/InspectorView's city form),
  // same as every zone-list type's `pois` (see _regenerateZoneList/WorldLayoutModel.setZonePois) — it's
  // simply that `_zoneSnapshot` only ever captures `{type, biome}`, not whatever type-specific
  // sub-object (`city`/`pois`) rides alongside them, so there's nothing for this method to restore
  // beyond re-triggering that sub-object's own bare defaults via setZoneType.
  _restoreZoneSnapshot(cellIndex, before) {
    this.worldLayout.clearZone(cellIndex);
    if (before.type === 'city') this.worldLayout.setZoneType(cellIndex, 'city', {});
    else if (before.type === 'farmland' || before.type === 'pasture' || before.type === 'glade' || before.type === 'plain') this.worldLayout.setZoneType(cellIndex, before.type, {});
    if (before.biome !== undefined) this.worldLayout.setZoneBiome(cellIndex, before.biome);
  }

  // Golden-angle hue spacing stays visually distinct for any location count without needing a fixed-
  // size palette or per-location color storage — the same index always lands on the same hue for as
  // long as the location stays in the list (list order is stable; only append/remove change it).
  colorForLocation(id) {
    const index = this.worldLayout.locations.findIndex((l) => l.id === id);
    if (index < 0) return '#888';
    const hue = (index * 137.508) % 360;
    return `hsl(${hue}, 65%, 55%)`;
  }

  colorForZoneType(type) {
    // An untyped cell has no `type` field at all (see WorldLayoutModel.setZoneType — 'plain' clears the
    // record rather than storing type:'plain'), so falsy must resolve to the SAME 'plain' color, not the
    // unrelated unknown-type fallback gray below.
    return ZONE_TYPE_COLORS[type || 'plain'] ?? '#888';
  }

  // ---- Gameplay/Visual tabs gated + clipped by the active location (see ToolController's injected
  // `canEditLocation` hook, wired to canEditAt below by EditorController) ----

  // Every cell INDEX (not its polygon — see assignedCellPolygons below for that) currently assigned to
  // the active location — [] with no active location, or with an active location that has no cells
  // assigned yet. Recomputed on demand each call (cheap: at most the handful of cells one location
  // realistically owns, out of the field's own small total) rather than cached, same "derived, not
  // stored" spirit as getAdjacency/getRoads, just without their own caching since this is keyed off
  // `activeLocationId` too (one more cache axis not worth adding for something this cheap). Used by the
  // Gameplay tab's tree adapter (see GameplayTreeAdapter) to build one root tree node per assigned cell —
  // assignedCellPolygons is expressed in terms of this rather than duplicating the same iteration.
  assignedCellIndexes(map) {
    if (!this.activeLocationId) return [];
    const field = this.getField(map);
    const indexes = [];
    field.cells.forEach((cell, i) => {
      if (cell.points.length >= 3 && this.worldLayout.locationIdForCell(i) === this.activeLocationId) indexes.push(i);
    });
    return indexes;
  }

  // Every cell (as a raw points polygon) currently assigned to the active location — see
  // assignedCellIndexes above for the index-only version. Public (not `_`-prefixed): this is now the
  // real, load-bearing definition of "the active location's own playable area" — used for the edit
  // clip (canEditAt below), the navmesh bake's own base shape (see EditorController._onSaveAll /
  // bakeNavMesh.js, which unions these instead of starting from a map-wide rectangle that no longer
  // exists), and CanvasView's background-bounds highlight.
  assignedCellPolygons(map) {
    const field = this.getField(map);
    return this.assignedCellIndexes(map).map((i) => field.cells[i].points);
  }

  // Coarse gate: is editing even possible right now — used by ToolController.setView's Gameplay/Visual
  // switch guard.
  canEdit() {
    return !!this.activeLocationId;
  }

  // Fine-grained point-containment gate — used by every placement/commit path in ToolController (see
  // its `canEditLocation` hook). Omitting `pt` degrades to the same "is there an active location at
  // all" check as canEdit() above, so ToolController's setView (which has no specific point to test)
  // and every per-placement call site can share this one function instead of two nearly-identical ones.
  canEditAt(map, pt) {
    if (!this.activeLocationId) return false;
    if (pt === undefined) return true;
    return this.assignedCellPolygons(map).some((points) => pointInPolygon(pt, points));
  }

  _persist() {
    this._io.save(this.worldLayout);
  }
}
