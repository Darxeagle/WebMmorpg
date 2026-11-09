import { KIND_TO_ARRAY } from '../model/MapModel.js';
import { labelForShape } from './shapeLabel.js';
import { shapeTreeRow } from './shapeTreeRow.js';
import { cityPendingId, parseCityPendingId } from './cityPendingId.js';
import { cityDeleteConfirmMessage } from './cityDeleteConfirm.js';
import { gladePendingId, parseGladePendingId } from './gladePendingId.js';
import { gladeDeleteConfirmMessage } from './gladeDeleteConfirm.js';
import { farmlandPendingId, parseFarmlandPendingId } from './farmlandPendingId.js';
import { farmlandDeleteConfirmMessage } from './farmlandDeleteConfirm.js';
import { pasturePendingId, parsePasturePendingId } from './pasturePendingId.js';
import { pastureDeleteConfirmMessage } from './pastureDeleteConfirm.js';
import { plainPendingId, parsePlainPendingId } from './plainPendingId.js';
import { plainDeleteConfirmMessage } from './plainDeleteConfirm.js';

// Round 3 folded the old separate Visual tab into this one — colorZones are now bucketed by cellIndex
// exactly like every other Gameplay kind (see this class's header), so they just join the generic array
// list below rather than needing any adapter-specific section of their own. bakedObstacles deliberately
// stay OUT of this list — they're derived "Save & Bake" output (see CanvasView.showBaked), not authored
// content an author browses/selects by name, so they don't get a tree row at all, only their canvas
// rendering (gated by the same "Show Baked" toggle).
const GAMEPLAY_KIND_ARRAYS = ['obstacleRects', 'obstaclePolygons', 'grids', 'zones', 'points', 'decor', 'colorZones'];

// Generator-backed cell types (Round 3 added 'glade' alongside Round 2's 'city'; this pass — see the
// map-editor world-layout-options brief — adds 'farmland'/'pasture'/'plain', generalizing glade's own
// "options -> generator -> baked POI-list output" pattern onto all 3) — each is a Voronoi cell type
// whose content is generated into one MapModel.groups entry rather than placed shape-by-shape, and each
// needs the exact same "pending row before anything's generated, expandable real-group row with its own
// delete confirm after" tree shape (see _generatorChildNode below). Factored into one small per-type spec
// table instead of copy-pasting the same city-shaped logic once per type — see client/src/view's
// BuffTooltip/BuffChipRow for the same "factor out the second call site" precedent this repo already
// follows elsewhere. City stays structurally special (see `_cityChildren`'s own ternary below and its
// header comment) — everything else (glade/farmland/pasture/plain) falls through to the generic flat
// member-row rendering unchanged.
// Exported so InspectorView's generator forms can reuse each type's `deleteTitle`/`parsePendingId` on
// their own delete button / render() dispatch instead of hand-duplicating the same strings/parsers a
// second time (same reasoning as sharing cityDeleteConfirmMessage/gladeDeleteConfirmMessage between the
// two call sites).
export const GENERATOR_TYPES = {
  city: {
    groupCellField: 'cityCellIndex',
    pendingId: cityPendingId,
    parsePendingId: parseCityPendingId,
    pendingLabel: 'Город — сгенерировать',
    deleteTitle: 'Удалить город целиком, вместе со всеми его объектами',
    confirmMessage: cityDeleteConfirmMessage,
  },
  glade: {
    groupCellField: 'gladeCellIndex',
    pendingId: gladePendingId,
    parsePendingId: parseGladePendingId,
    pendingLabel: 'Поляна — сгенерировать',
    deleteTitle: 'Удалить поляну целиком, вместе со всеми её объектами',
    confirmMessage: gladeDeleteConfirmMessage,
  },
  farmland: {
    groupCellField: 'farmlandCellIndex',
    pendingId: farmlandPendingId,
    parsePendingId: parseFarmlandPendingId,
    pendingLabel: 'Ферма — сгенерировать',
    deleteTitle: 'Удалить ферму целиком, вместе со всеми её объектами',
    confirmMessage: farmlandDeleteConfirmMessage,
  },
  pasture: {
    groupCellField: 'pastureCellIndex',
    pendingId: pasturePendingId,
    parsePendingId: parsePasturePendingId,
    pendingLabel: 'Пастбище — сгенерировать',
    deleteTitle: 'Удалить пастбище целиком, вместе со всеми его объектами',
    confirmMessage: pastureDeleteConfirmMessage,
  },
  plain: {
    groupCellField: 'plainCellIndex',
    pendingId: plainPendingId,
    parsePendingId: parsePlainPendingId,
    pendingLabel: 'Равнина — сгенерировать',
    deleteTitle: 'Удалить равнину целиком, вместе со всеми её объектами',
    confirmMessage: plainDeleteConfirmMessage,
  },
};

// Gameplay tab's tree nodes (see TreeView / Round 2 of the map-editor city-generation brief, point 3):
// one root node per Voronoi cell assigned to the active location (see
// LocationsController.assignedCellIndexes), nesting every Gameplay shape whose `cellIndex` matches (see
// ToolController._stampCellIndex — already stamps this at creation/move time, nothing to do here but
// read it). A cell typed as any GENERATOR_TYPES entry also gets its own generator child node: either its
// generated MapModel.groups entry, expandable to its own member shapes (same collapsible-row-with-
// indented-members pattern the old LayersView's _groupRow/_groupMemberRow used for the old flat Groups
// section), or — if nothing's been generated for it yet — a "Generate" row selecting into InspectorView's
// own city/zone-list params form via a synthetic id (see cityPendingId.js and each other type's own
// pendingId.js-based file). A sibling "Unassigned" node
// buckets every shape that isn't part of an assigned cell's own membership — this is where ALL of
// the map's pre-existing content (anything ever placed before Round 2, or outside any cell)
// lives, and always will until an author assigns its cells to a location; hidden when empty so it
// doesn't clutter the tree once everything's been assigned.
//
// Two edge cases the brief specifically calls out, both resolved the same way — "graceful, bucket into
// Unassigned, never silently drop the shape from the tree entirely":
//   - A shape's `cellIndex` points at a cell that's no longer assigned to the active location (e.g. the
//     location's own cell assignment changed since the shape was placed) — falls into Unassigned, same
//     as a shape with no cellIndex at all, since `assignedSet` below only contains CURRENTLY assigned
//     indexes.
//   - A group's own cell-index field (cityCellIndex/gladeCellIndex) doesn't resolve to a currently-
//     eligible cell of its OWN type (assigned to the active location AND still zoned that same type —
//     e.g. the cell was re-typed away, or the group predates the cell losing its location assignment) —
//     that group is simply not "eligible" (see `_eligibleGeneratorGroups` below), so its member shapes
//     are never excluded from the ordinary cellIndex-based bucketing and fall through to Unassigned
//     exactly like any other orphaned shape.
export class GameplayTreeAdapter {
  constructor(map, tools, locationsController, { confirmFn } = {}) {
    this.map = map;
    this.tools = tools;
    this.lc = locationsController;
    this._confirm = confirmFn ?? ((msg) => confirm(msg));
    this._collapsed = new Set(); // cellIndex (number) or 'unassigned' explicitly collapsed by the user — cell nodes default expanded
    // Per-type generator sub-node expand state, keyed by cellIndex — one Set per GENERATOR_TYPES entry,
    // built generically so a future registry addition never needs a matching edit here too.
    this._expandedGenerator = Object.fromEntries(Object.keys(GENERATOR_TYPES).map((type) => [type, new Set()]));
  }

  buildNodes() {
    const map = this.map;
    const assignedIndexes = this.lc.assignedCellIndexes(map);
    const assignedSet = new Set(assignedIndexes);
    const eligibleGroupsByType = {};
    const generatorSet = new Set();
    for (const type of Object.keys(GENERATOR_TYPES)) {
      const groups = this._eligibleGeneratorGroups(type, assignedSet);
      eligibleGroupsByType[type] = groups;
      for (const group of groups.values()) for (const id of group.memberIds) generatorSet.add(id);
    }

    const allShapes = this._allGameplayShapes();
    const nodes = assignedIndexes.map((cellIndex) => this._cellNode(cellIndex, allShapes, generatorSet, eligibleGroupsByType));
    const unassigned = this._unassignedNode(allShapes, assignedSet, generatorSet);
    if (unassigned.children.length > 0) nodes.push(unassigned);
    return nodes;
  }

  // Only a group whose own cell-index field is BOTH currently assigned to the active location AND still
  // zoned as its OWN generator type gets to claim its members out of the generic cellIndex bucketing
  // (see this class's header) — an orphaned group (re-typed cell, reassigned location, stale field after
  // a reroll) has to give its members back to ordinary bucketing rather than making them vanish from the
  // tree entirely.
  _eligibleGeneratorGroups(type, assignedSet) {
    const { groupCellField } = GENERATOR_TYPES[type];
    const map = new Map();
    for (const group of this.map.groups) {
      const cellIndex = group[groupCellField];
      if (cellIndex === undefined) continue;
      if (!assignedSet.has(cellIndex)) continue;
      if (this.lc.worldLayout.zoneForCell(cellIndex)?.type !== type) continue;
      map.set(cellIndex, group);
    }
    return map;
  }

  _allGameplayShapes() {
    const shapes = [];
    for (const arrayName of GAMEPLAY_KIND_ARRAYS) for (const shape of this.map[arrayName]) shapes.push(shape);
    return shapes;
  }

  _cellNode(cellIndex, allShapes, generatorSet, eligibleGroupsByType) {
    const zone = this.lc.worldLayout.zoneForCell(cellIndex);
    const members = allShapes.filter((s) => s.cellIndex === cellIndex && !generatorSet.has(s.id));
    const children = members
      .slice()
      .reverse() // topmost-drawn first, same convention every other section in this tree already uses
      .map((shape) => this._shapeRow(shape, `cell:${cellIndex}`));
    if (zone?.type && GENERATOR_TYPES[zone.type]) {
      children.push(this._generatorChildNode(zone.type, cellIndex, eligibleGroupsByType[zone.type].get(cellIndex)));
    }

    return {
      id: `cell:${cellIndex}`,
      label: `Ячейка #${cellIndex}${zone?.type ? ` (${zone.type})` : ''}`,
      expandable: true,
      expanded: !this._collapsed.has(cellIndex),
      onToggle: () => this._toggle(this._collapsed, cellIndex),
      children,
    };
  }

  _generatorChildNode(type, cellIndex, group) {
    const spec = GENERATOR_TYPES[type];
    if (!group) {
      const id = spec.pendingId(cellIndex);
      return {
        id,
        label: spec.pendingLabel,
        selected: id === this.tools.selectedId,
        onClick: () => this.tools.selectShape(id),
      };
    }
    const expandedSet = this._expandedGenerator[type];
    const expanded = expandedSet.has(cellIndex);
    return {
      id: group.id,
      label: `${group.name} (${group.memberIds.length})`,
      selected: group.id === this.tools.selectedId,
      expandable: true,
      expanded,
      onToggle: () => this._toggle(expandedSet, cellIndex),
      onClick: () => this.tools.selectShape(group.id),
      actions: [{ icon: '✕', title: spec.deleteTitle, onClick: () => this._deleteGenerator(group, spec) }],
      children: type === 'city' ? this._cityChildren(group) : group.memberIds.map((id) => this._groupMemberRow(id)).filter(Boolean),
    };
  }

  // City's flat MapModel.groups member list gets two extra display-only nesting levels here:
  //   - The Plaza (kind:'Plaza', see cityGenerator.js) renders as its own expandable sub-node, and its
  //     own pavement colorZone (name 'Plaza Pavement' — identified by the same tag cityGenerator.js
  //     already stamps on it, no new field invented just for this) renders as THAT node's one child — the
  //     pavement is part of the plaza itself, not something separately placed.
  //   - Each house SPOT (a grid stamped with `houseIndex` — `!== undefined`, not a truthy check, since
  //     index 0 is falsy) renders as its own expandable sub-node too, with its 2 POI points (matched by
  //     the SAME houseIndex stamped on them, not name-string matching — fragile once an author renames a
  //     spot) as its children.
  // Both are flat siblings of the wall/tower pieces and of each other — NOT nested under Plaza (they're
  // arranged AROUND it, not owned by it). A grid/point with `houseIndex === undefined` — an ordinary
  // shape, or content generated BEFORE this feature shipped (see cityGenerator.js's own header on
  // backward compatibility) — falls through to the flat _groupMemberRow exactly as today. Purely a
  // tree-rendering partition of one flat group — see cityGenerator.js's own header for why this isn't a
  // second grouping data structure.
  _cityChildren(group) {
    const shapes = group.memberIds.map((id) => this.map.findById(id)).filter(Boolean);
    const plaza = shapes.find((s) => s.kind === 'Plaza');
    const pavementIds = new Set(shapes.filter((s) => s.name === 'Plaza Pavement').map((s) => s.id));
    const houseSpots = shapes.filter((s) => this.map.kindOf(s.id) === 'grid' && s.houseIndex !== undefined);
    const houseSpotIds = new Set(houseSpots.map((s) => s.id));
    const housePoiIds = new Set(
      shapes.filter((s) => this.map.kindOf(s.id) === 'point' && s.houseIndex !== undefined).map((s) => s.id)
    );
    const rows = shapes
      .filter((s) => s !== plaza && !pavementIds.has(s.id) && !houseSpotIds.has(s.id) && !housePoiIds.has(s.id))
      .map((s) => this._groupMemberRow(s.id));
    if (plaza) {
      const key = `plaza:${group.id}`;
      rows.push({
        id: plaza.id,
        label: labelForShape(plaza, this.map.kindOf(plaza.id)),
        selected: plaza.id === this.tools.selectedId,
        expandable: true,
        expanded: !this._collapsed.has(key),
        onToggle: () => this._toggle(this._collapsed, key),
        onClick: () => this.tools.selectShape(plaza.id),
        children: shapes.filter((s) => pavementIds.has(s.id)).map((s) => this._groupMemberRow(s.id)),
      });
    }
    for (const spot of houseSpots) {
      const key = `house:${group.id}:${spot.houseIndex}`;
      const poiChildren = shapes.filter((s) => housePoiIds.has(s.id) && s.houseIndex === spot.houseIndex).map((s) => this._groupMemberRow(s.id));
      rows.push({
        id: spot.id,
        label: labelForShape(spot, this.map.kindOf(spot.id)),
        selected: spot.id === this.tools.selectedId,
        expandable: true,
        expanded: !this._collapsed.has(key),
        onToggle: () => this._toggle(this._collapsed, key),
        onClick: () => this.tools.selectShape(spot.id),
        children: poiChildren,
      });
    }
    return rows;
  }

  _groupMemberRow(id) {
    const shape = this.map.findById(id);
    if (!shape) return null;
    return {
      id,
      label: labelForShape(shape, this.map.kindOf(id)),
      selected: id === this.tools.selectedId,
      onClick: () => this.tools.selectShape(id),
    };
  }

  _deleteGenerator(group, spec) {
    if (this._confirm(spec.confirmMessage(group))) {
      this.tools.deleteGroup(group.id);
    }
  }

  _unassignedNode(allShapes, assignedSet, generatorSet) {
    const members = allShapes.filter((s) => !generatorSet.has(s.id) && !(s.cellIndex !== undefined && assignedSet.has(s.cellIndex)));
    const expanded = !this._collapsed.has('unassigned');
    return {
      id: 'unassigned',
      label: `Unassigned (${members.length})`,
      expandable: true,
      expanded,
      onToggle: () => this._toggle(this._collapsed, 'unassigned'),
      children: members
        .slice()
        .reverse()
        .map((shape) => this._shapeRow(shape, 'unassigned')),
    };
  }

  // Scoped by bucket (cell/unassigned) AND kind — reordering only ever makes sense within the same
  // kind's own backing array (see MapModel.moveToIndex), same restriction the old flat LayersView
  // enforced via `map.kindOf`. Also scoping by bucket (not just kind) is a deliberate Round 2 choice: a
  // shape's `cellIndex` is unrelated to its position within its kind's array, so allowing a cross-cell
  // drop here would visually "move" a row between cell subtrees without actually changing which cell
  // owns it — it would just snap back under its real cell on the next render. Scoping the drag to one
  // bucket keeps the still-useful within-bucket "layer order" reordering while avoiding that confusing
  // dead end. The row shape itself (select/drag/drop wiring) is shared via shapeTreeRow.js.
  _shapeRow(shape, bucketId) {
    const kind = this.map.kindOf(shape.id);
    return shapeTreeRow(this.map, this.tools, shape, `${bucketId}:${kind}`, this._realIndexOf(shape, kind));
  }

  _realIndexOf(shape, kind) {
    const arrayName = KIND_TO_ARRAY[kind];
    return this.map[arrayName].indexOf(shape);
  }

  _toggle(set, key) {
    if (set.has(key)) set.delete(key);
    else set.add(key);
  }
}
