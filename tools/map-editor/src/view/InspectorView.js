import { gridDimensions } from '../navmesh/geometry.js';
import { GROUND_FEATHER_MIN, GROUND_FEATHER_MAX, GROUND_EDGE_MIN, GROUND_EDGE_MAX, GROUND_HEIGHT_MIN, GROUND_HEIGHT_MAX, GROUND_ORDER_MIN, GROUND_ORDER_MAX } from '../model/MapModel.js';
import { effectiveDecorFlags } from '../navmesh/decorFootprint.js';
import { GENERATOR_TYPES } from './GameplayTreeAdapter.js';
import { cityDeleteConfirmMessage } from './cityDeleteConfirm.js';
import { DEFAULT_POI_TYPE } from '../locations/zoneListGenerator.js';
import {
  DEFAULT_WALL_INSET,
  DEFAULT_WALL_THICKNESS,
  DEFAULT_WALL_COLOR,
  DEFAULT_GATE_WIDTH,
  DEFAULT_HOUSE_COUNT,
  HOUSE_SPOT_CELL_SIZE,
  DEFAULT_HOUSE_SIZE,
  DEFAULT_HOUSE_DISTANCE,
  DEFAULT_PLAZA_COLOR,
  DEFAULT_PLAZA_PAVEMENT_COLOR,
  DEFAULT_OUTSKIRTS_COLOR,
  houseTransformAt,
  houseFootprintPx,
} from '../locations/cityGenerator.js';

const ZONE_TYPES = ['plain', 'city', 'farmland', 'pasture', 'glade'];

// Russian display strings for the 4 zone-list types' shared form (_renderZoneListForm) — `notGenerated`
// and `accusative` both need per-type gender agreement ('поляна'/'ферма'/'равнина' are feminine,
// 'пастбище' is neuter), so these can't just be derived from GENERATOR_TYPES' own (differently-cased)
// pendingLabel/deleteTitle strings.
const ZONE_LIST_LABELS = {
  glade: { name: 'Поляна', notGenerated: 'не сгенерирована', accusative: 'поляну' },
  farmland: { name: 'Ферма', notGenerated: 'не сгенерирована', accusative: 'ферму' },
  pasture: { name: 'Пастбище', notGenerated: 'не сгенерировано', accusative: 'пастбище' },
  plain: { name: 'Равнина', notGenerated: 'не сгенерирована', accusative: 'равнину' },
};

// Property panel for whatever's currently the editing target — a selected shape on the Location tab (the
// original job of this class, since folded the old Gameplay+Visual tabs into one), a selected generator
// tree node (a MapModel.groups entry OR, if nothing's been generated for that cell yet, a synthetic
// "pending" id — see GameplayTreeAdapter.js's GENERATOR_TYPES table and each type's own pendingId.js-
// based file — all routed through ToolController.selectedId, the same single selection field every other
// kind already used, per Round 2's decision not to grow a second parallel selectedGroupId/selectedCellIndex
// concept alongside it), or (while the World tab is active) the current multi-cell selection's bulk
// type/biome editor — see LocationsController.selectedCellIndexes/setCellType/setCellBiome. Re-rendered
// on every change.
export class InspectorView {
  constructor(container, mapModel, tools, locationsController, onChange, { confirmFn } = {}) {
    this.el = container;
    this.map = mapModel;
    this.tools = tools;
    this.lc = locationsController;
    this.onChange = onChange;
    // Injectable (defaulting to the real browser dialog), same idiom LocationsController/
    // GameplayTreeAdapter already use — see this class's own city-form delete button below, the other
    // entry point to the same destructive action GameplayTreeAdapter's own _deleteCity already covers.
    this._confirm = confirmFn ?? ((msg) => confirm(msg));
    // The decor registry's id -> type table (EditorController wires it), or a function returning null while it is not loaded: the decor form reads the type's label,
    // base colour and default flags from it.
    this.decorTypes = () => null;
  }

  render() {
    // The World tab has nothing of MapModel's for `tools.selectedId` to ever point at (see
    // ToolController's own header comment) — its equivalent "what's being edited right now" is the cell
    // multi-selection.
    if (this.tools.view === 'locations') {
      this._renderLocationsSelection();
      return;
    }

    const id = this.tools.selectedId;

    // A "Generate" row was clicked (see GameplayTreeAdapter._generatorChildNode) — nothing real exists
    // yet for this cell, so there's no group/shape to look up, just the cell index to generate into.
    // Loops over GENERATOR_TYPES (see GameplayTreeAdapter.js) instead of hand-checking each type by
    // name — city routes to its own dedicated form (structurally different, Pass 2's own concern);
    // every zone-list type (glade/farmland/pasture/plain) shares one (_renderZoneListForm).
    for (const [zoneType, spec] of Object.entries(GENERATOR_TYPES)) {
      const pendingCellIndex = spec.parsePendingId(id);
      if (pendingCellIndex === null) continue;
      if (zoneType === 'city') this._renderCityForm(pendingCellIndex, null);
      else this._renderZoneListForm(pendingCellIndex, null, zoneType);
      return;
    }

    // A City/zone-list tree node pointing at a real, already-generated group (see
    // GameplayTreeAdapter._generatorChildNode) — groups aren't a MapModel-shape-kind (map.findById/
    // kindOf don't search them, see MapModel's own header comment), so they're checked for explicitly,
    // ahead of the ordinary shape lookup below.
    const group = id ? this.map.groups.find((g) => g.id === id) : null;
    if (group) {
      for (const [zoneType, spec] of Object.entries(GENERATOR_TYPES)) {
        if (group[spec.groupCellField] === undefined) continue;
        if (zoneType === 'city') this._renderCityForm(group[spec.groupCellField], group);
        else this._renderZoneListForm(group[spec.groupCellField], group, zoneType);
        return;
      }
    }

    const shape = id ? this.map.findById(id) : null;
    if (!shape) {
      this.el.innerHTML = '<div class="empty">Ничего не выбрано</div>';
      return;
    }
    const kind = this.map.kindOf(id);
    this.el.innerHTML = `<h3>${kind}</h3>`;

    // Decor (billboard props) has a read-only form this round: placing and editing them is the map-agent's job (decor.add, shape.set), the editor keeps them intact and
    // lets you move (drag on the canvas), delete (Delete) and undo them.
    if (kind === 'decor') {
      this._renderDecorForm(shape);
      return;
    }

    // Every kind is nameable — shown first, ahead of any kind-specific fields below (zone/point also
    // have their own separate "Kind" field, e.g. "Home" — a different concept, kept in their own
    // branch). Purely an authoring label: read by the Gameplay/Visual tree adapters for each row's own
    // label (see shapeLabel.js), otherwise unused.
    this._textRow('Name', shape.name ?? '', (v) => (shape.name = v));

    if (kind === 'rect') {
      this._numberRow('X', shape.centerX, (v) => (shape.centerX = v));
      this._numberRow('Y', shape.centerY, (v) => (shape.centerY = v));
      this._numberRow('Width', shape.width, (v) => (shape.width = v));
      this._numberRow('Height', shape.height, (v) => (shape.height = v));
      this._numberRow('Rotation°', shape.rotationDeg, (v) => (shape.rotationDeg = v));
      // Optional — mirrors the zone/point tools' own Kind field UX, but omits the field entirely
      // when blank rather than persisting an empty string (see this repo's "no zero/default values
      // in JSON tables" convention). Already consumed downstream: compileClientMap.js carries
      // rect.kind/rect.npc through for the client to render a house + its resident NPC (see
      // a map's House-kind obstacleRects) — this was
      // the only place in the editor with no UI to actually set them.
      this._textRow('Kind', shape.kind ?? '', (v) => this._setOptional(shape, 'kind', v));
      this._textRow('NPC', shape.npc ?? '', (v) => this._setOptional(shape, 'npc', v));
    } else if (kind === 'polygon') {
      this._infoRow('Points', shape.points.length);
    } else if (kind === 'grid') {
      // A city-generated house spot (see cityGenerator.js) is identified purely by the PRESENCE of a
      // stamped houseIndex — `!== undefined`, not a truthy check, since index 0 is falsy — and gets its
      // own deliberately narrower form instead of the ordinary grid fields below (see
      // _renderHouseSpotForm's own header).
      if (shape.houseIndex !== undefined) {
        this._renderHouseSpotForm(shape);
      } else {
        this._numberRow('X', shape.centerX, (v) => (shape.centerX = v));
        this._numberRow('Y', shape.centerY, (v) => (shape.centerY = v));
        this._numberRow('Width', shape.width, (v) => this.map.resizeGrid(shape.id, { width: v }));
        this._numberRow('Height', shape.height, (v) => this.map.resizeGrid(shape.id, { height: v }));
        this._numberRow('Cell Size', shape.cellSize, (v) => this.map.resizeGrid(shape.id, { cellSize: v }));
        this._numberRow('Rotation°', shape.rotationDeg, (v) => (shape.rotationDeg = v));
        // Optional (see MapModel.addGrid) — a building/house template's color, mainly meaningful for
        // grids stamped by the city generator (see cityGenerator.js), but editable on any grid.
        this._colorRow('Color', shape.color ?? '#000000', (v) => (shape.color = v));
        const { cols, rows } = gridDimensions(shape);
        const wallCount = shape.walls.filter(Boolean).length;
        this._infoRow('Cells', `${cols}×${rows} (${wallCount} walls)`);
      }
    } else if (kind === 'zone') {
      this._textRow('Kind', shape.kind, (v) => (shape.kind = v));
      this._infoRow('Points', shape.points.length);
    } else if (kind === 'point') {
      this._textRow('Kind', shape.kind, (v) => (shape.kind = v));
      this._numberRow('X', shape.x, (v) => (shape.x = v));
      this._numberRow('Y', shape.y, (v) => (shape.y = v));
    } else if (kind === 'colorZone') {
      this._colorRow('Color', shape.color, (v) => (shape.color = v));
      this._groundEdgeRows(shape);
      this._infoRow('Points', shape.points.length);
      // Layer/front-back reordering now lives in the layers list (see GameplayTreeAdapter's drag-reorder
      // wiring, via TreeView) — one place for it instead of duplicating the same buttons here.
    } else if (kind === 'road') {
      // A hand-drawn decorative road (see ToolController's 'road' tool / MapModel.addRoad) — stored
      // as a colorZones entry, distinguished here purely for the title (see MapModel.kindOf) and this
      // extra Width field, which the Color/Points rows below don't otherwise need to know about.
      this._colorRow('Color', shape.color, (v) => (shape.color = v));
      this._numberRow('Width', shape.road.width, (v) => this.map.updateRoadWidth(shape.id, v));
      this._groundEdgeRows(shape);
      this._infoRow('Points', shape.points.length);
    } else if (kind === 'bakedObstacle') {
      // Same color-swatch pattern as colorZone above, reused as-is — see "Save & Bake"
      // (EditorController._onSaveAll / navmesh/bakeObstacles.js) for where these polygons
      // come from. No front/back reordering here: unlike hand-authored colorZones, these are a
      // generated, flat (non-overlapping-by-construction, thanks to the union) set.
      this._colorRow('Color', shape.color, (v) => (shape.color = v));
      this._infoRow('Points', shape.points.length);
    }
  }

  // The read-only form of a decor object: type (with its label when the registry is loaded), colour, scale, flip, the position, and whether it blocks walking / shots —
  // the flags that count (its own, else its type's), saying which of the two it is.
  _renderDecorForm(shape) {
    const type = this.decorTypes()?.get(shape.type);
    this._infoRow('Type', type ? `${type.label} (${shape.type})` : `${shape.type} (not in the decor registry)`);
    if (shape.name) this._infoRow('Name', shape.name);
    const swatch = (hex) => `<span style="display:inline-block;width:14px;height:14px;vertical-align:middle;background:${hex};border:1px solid #000"></span> ${hex}`;
    this._infoRow('Color', shape.color ? swatch(shape.color) : type ? `${swatch(type.color)} (the type's own)` : 'the type\'s own');
    this._infoRow('Scale', shape.scale ?? 1);
    this._infoRow('Flip', shape.flip === true ? 'yes' : 'no');
    this._infoRow('X', shape.x);
    this._infoRow('Y', shape.y);
    if (type) {
      const flags = effectiveDecorFlags(shape, type);
      const source = (key) => (typeof shape[key] === 'boolean' ? ' (set on this object)' : ' (the type\'s default)');
      this._infoRow('Walk through', `${flags.passable ? 'yes' : 'no'}${source('passable')}`);
      this._infoRow('Shots pass', `${flags.shootThrough ? 'yes' : 'no'}${source('shootThrough')}`);
    }
  }

  // A city-generated house spot's own narrow form (see cityGenerator.js's header for the model) — LIVE
  // fields, same _numberRow pattern as an ordinary shape (writes straight onto the shape + calls
  // this.onChange()), NEVER regenerateCity/a full city regen. Deliberately narrower than the ordinary
  // grid form above: no raw X/Y/rotation fields (this spot's position/rotation are DERIVED from the
  // ring math, not free-standing), no Color field (the house-color concept is fully dropped, not just
  // from the city form).
  _renderHouseSpotForm(shape) {
    this._numberRow('Size', shape.size, (v) => {
      shape.size = v;
      const footprint = houseFootprintPx(v);
      this.map.resizeGrid(shape.id, { width: footprint, height: footprint, cellSize: HOUSE_SPOT_CELL_SIZE });
    });

    // Each offset field recomputes centerX/centerY/rotationDeg through the SAME houseTransformAt formula
    // generateCity's own loop uses, so a live Inspector edit reproduces the exact position a full
    // regeneration would place this spot at — see cityGenerator.js's own header. Needs the owning city
    // group's cityParams (houseCount/houseDistance) and the cell's own site, same field-access pattern
    // _renderCityForm already uses.
    const applyOffsets = () => {
      const group = this.map.groups.find((g) => g.id === shape.groupId);
      // Reads the owning city's options from the WorldLayoutModel sidecar (the real source of truth as
      // of this pass), NOT group.cityParams — group.cityParams is now only a denormalized, display-only
      // copy stamped by cityGenerator.js itself (see its own header) and can drift stale once an author
      // edits the city form's fields without regenerating (the sidecar updates immediately on every
      // field's auto-commit — see _renderCityForm's own `commit` — but group.cityParams only updates on
      // the NEXT actual regeneration). A live per-spot offset edit here must never use that stale copy.
      const cityOptions = group ? this.lc.worldLayout.zoneForCell(group.cityCellIndex)?.city : undefined;
      if (!cityOptions || group.cityCellIndex === undefined) return;
      const field = this.lc.getField(this.map);
      const cell = field.cells[group.cityCellIndex];
      if (!cell) return;
      const houseCount = cityOptions.houseCount ?? DEFAULT_HOUSE_COUNT;
      const houseDistance = cityOptions.houseDistance ?? DEFAULT_HOUSE_DISTANCE;
      const { x, y, rotationDeg } = houseTransformAt(
        cell.site,
        shape.houseIndex,
        houseCount,
        houseDistance,
        shape.distanceOffset ?? 0,
        shape.angleOffsetDeg ?? 0,
        shape.rotationOffsetDeg ?? 0
      );
      shape.centerX = x;
      shape.centerY = y;
      shape.rotationDeg = rotationDeg;
    };

    this._numberRow('Дистанция (смещение)', shape.distanceOffset ?? 0, (v) => {
      shape.distanceOffset = v;
      applyOffsets();
    });
    this._numberRow('Угол (смещение, °)', shape.angleOffsetDeg ?? 0, (v) => {
      shape.angleOffsetDeg = v;
      applyOffsets();
    });
    this._numberRow('Поворот (смещение, °)', shape.rotationOffsetDeg ?? 0, (v) => {
      shape.rotationOffsetDeg = v;
      applyOffsets();
    });

    const { cols, rows } = gridDimensions(shape);
    const wallCount = shape.walls.filter(Boolean).length;
    this._infoRow('Cells', `${cols}×${rows} (${wallCount} walls)`);
  }

  // Sets an optional string field, deleting it instead of persisting an empty string — see the rect
  // Kind/NPC fields above.
  _setOptional(shape, field, value) {
    const trimmed = (value ?? '').trim();
    if (trimmed) shape[field] = trimmed;
    else delete shape[field];
  }

  // Every numeric field in this panel — position, size, rotation, cell size — is a whole number (see
  // geometry.js's roundPoint/MapModel's add* methods for the same rule elsewhere); `step="1"` hints
  // the browser's native spinner arrows to match, and both the typed-value and drag-scrub paths below
  // round on their way into `onSet`.
  _numberRow(label, value, onSet) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<label class="drag-label">${label}</label><input type="number" step="1" value="${Math.round(value)}">`;
    const input = row.querySelector('input');
    input.addEventListener('change', (e) => {
      onSet(Math.round(Number(e.target.value) || 0));
      this.onChange();
    });
    this._bindScrub(row.querySelector('label'), input, onSet);
    this.el.appendChild(row);
  }

  // Unity-inspector-style value scrubbing: click-hold a numeric field's own label and drag left/right
  // — the value changes by exactly how far the mouse has moved horizontally since the drag started (1
  // unit per pixel), updating live as you drag. No native drag-and-drop element/ghost involved, just
  // plain mouse tracking — nothing on screen "moves" from the drag gesture itself, only the value (and
  // whatever else reacts to it, e.g. the shape sliding on the canvas if this is its X/Y).
  //
  // `onSet` is optional — this is the ONE scrub binding every numeric field in this panel goes through,
  // live-committing shape properties (_numberRow, onSet given) and "staged" generator-form fields
  // (_formNumberRow / the per-vertex wall-distance list, onSet omitted) alike. Given, it commits+re-
  // renders on every drag tick, same as before. Omitted, dragging just reflects into the input's own
  // `.value` with no onChange/re-render — a staged field's other unsaved sibling fields in the same form
  // would otherwise get wiped out by a re-render mid-drag. `onDone`, if given, fires once when the drag
  // ends (mouseup) regardless of onSet — this is how _renderCityForm's auto-commit-on-any-change also
  // catches a scrub gesture, which never fires the input's own native 'change' event since nothing ever
  // focuses it. (_renderZoneListForm's POI fields don't use drag-scrub at all — see its own header.)
  //
  // Uses Pointer Events + setPointerCapture (not plain mousemove/mouseup on window) specifically so the
  // drag keeps tracking for the WHOLE gesture no matter where the cursor ends up on screen — including
  // outside this panel, over the canvas, or past the window edge.
  //
  // Capture is set on `document.documentElement` (the stable <html> element), NOT on `labelEl` itself —
  // this matters a lot for the `onSet` (live-committing) path: `onSet`+`this.onChange()` re-renders the
  // whole panel on EVERY drag tick (see InspectorView.render), which destroys and rebuilds this row's
  // DOM, including `labelEl`. A pointer capture held by an element that gets removed from the document
  // is released by the browser right then — so capturing on `labelEl` made the very first move tick
  // (which triggers the first re-render) silently end the capture, freezing the drag after moving by
  // whatever one tick's worth of delta was. Capturing on `document.documentElement` instead survives
  // every re-render (it's never destroyed), so pointermove keeps being redirected there for the whole
  // gesture regardless of how many times the panel underneath gets rebuilt. The staged (no onSet) path
  // never re-renders mid-drag, so it never actually needed this — but there's no reason for the two
  // paths to behave differently here, and a shared implementation is simpler than two.
  _bindScrub(labelEl, input, onSet, onDone) {
    labelEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); // avoid selecting the label's text while dragging
      const capture = document.documentElement;
      capture.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startValue = Number(input.value) || 0;
      document.body.classList.add('scrubbing');

      // For the onSet path, `input` itself goes stale after the first re-render — but it's never read
      // again below either, only the plain closure variables (startX/startValue) are. The staged (no
      // onSet) path keeps mutating the same `input` for the whole gesture, since nothing re-renders it.
      const onPointerMove = (moveEvent) => {
        const next = Math.round(startValue + (moveEvent.clientX - startX));
        if (onSet) {
          onSet(next);
          this.onChange();
        } else {
          input.value = String(next);
        }
      };
      const onPointerUp = () => {
        capture.releasePointerCapture(e.pointerId);
        capture.removeEventListener('pointermove', onPointerMove);
        capture.removeEventListener('pointerup', onPointerUp);
        document.body.classList.remove('scrubbing');
        onDone?.();
      };
      capture.addEventListener('pointermove', onPointerMove);
      capture.addEventListener('pointerup', onPointerUp);
    });
  }

  // An optional numeric field of a colour zone / road (watercolour edge tuning, relief): an empty box means "not set" and deletes the key from the shape (the client then picks a
  // default: from the zone's colour, or 0 for height / order); a typed number is kept only when it lies in [min, max] (and is a whole number when `integer`), anything else is
  // ignored and the box shows the stored value again.
  _optionalNumberRow(label, shape, field, { min, max, step, integer = false }) {
    const row = document.createElement('div');
    row.className = 'row';
    const stored = typeof shape[field] === 'number' ? shape[field] : '';
    row.innerHTML = `<label>${label}</label><input type="number" step="${step}" min="${min}" max="${max}" placeholder="default" value="${stored}">`;
    row.querySelector('input').addEventListener('change', (e) => {
      const text = e.target.value.trim();
      const v = Number(text);
      if (text === '') delete shape[field];
      else if (Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v))) shape[field] = v;
      this.onChange();
    });
    this.el.appendChild(row);
  }

  // The optional watercolour-edge fields of a ground zone or road (see MapModel.GROUND_FEATHER_MAX / GROUND_EDGE_MAX) and its relief: height (cm) and the paint-order
  // tie-breaker `order` (see MapModel.GROUND_HEIGHT_MAX / GROUND_ORDER_MAX, groundPaintOrder).
  _groundEdgeRows(shape) {
    this._optionalNumberRow('Feather (px)', shape, 'feather', { min: GROUND_FEATHER_MIN, max: GROUND_FEATHER_MAX, step: 1 });
    this._optionalNumberRow('Edge strength', shape, 'edge', { min: GROUND_EDGE_MIN, max: GROUND_EDGE_MAX, step: 0.05 });
    this._optionalNumberRow('Height (cm)', shape, 'height', { min: GROUND_HEIGHT_MIN, max: GROUND_HEIGHT_MAX, step: 50 });
    this._optionalNumberRow('Order', shape, 'order', { min: GROUND_ORDER_MIN, max: GROUND_ORDER_MAX, step: 1, integer: true });
  }

  _textRow(label, value, onSet) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<label>${label}</label><input type="text" value="${value ?? ''}">`;
    row.querySelector('input').addEventListener('change', (e) => {
      onSet(e.target.value);
      this.onChange();
    });
    this.el.appendChild(row);
  }

  // Real root cause of "the picker disappears after clicking it" (pre-existing, not a browser
  // limitation — my first attempt at this wrongly assumed it was): EditorController.render() rebuilds
  // this WHOLE panel's DOM on every model change, and the swatch's own 'input' event (which a native
  // <input type=color> fires continuously while its popup is open/being dragged) called `this.onChange()`
  // directly — destroying and recreating the very <input> element the open native popup is anchored to,
  // which closes it immediately. Fix: commit (onSet + onChange, i.e. the full model update + re-render)
  // only on 'change' (fires once, after the picker/field is done and closed on its own) for BOTH controls
  // — never on 'input'. Live-sync between the hex field and the swatch as the user types/drags still
  // happens on 'input', but purely as local DOM updates that don't touch the model or trigger a re-render,
  // so nothing gets torn down out from under an open picker or a focused, mid-edit text field.
  _colorRow(label, value, onSet) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<label>${label}</label><input type="text" class="hex-input" value="${value}" maxlength="7" spellcheck="false"><input type="color" class="hex-swatch" value="${value}">`;
    const hexInput = row.querySelector('.hex-input');
    const swatch = row.querySelector('.hex-swatch');
    const commit = (v) => {
      onSet(v);
      this.onChange();
    };
    hexInput.addEventListener('input', (e) => {
      if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) swatch.value = e.target.value; // local sync only — no commit while still typing
    });
    hexInput.addEventListener('change', (e) => commit(e.target.value));
    swatch.addEventListener('input', (e) => { hexInput.value = e.target.value; }); // local sync only — no commit while the picker is still open
    swatch.addEventListener('change', (e) => commit(e.target.value));
    this.el.appendChild(row);
  }

  _infoRow(label, value) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<label>${label}</label><span>${value}</span>`;
    this.el.appendChild(row);
  }

  _selectRow(label, value, options, onSet) {
    const row = document.createElement('div');
    row.className = 'row';
    const optionsHtml = options.map((o) => `<option value="${o.value}"${o.value === value ? ' selected' : ''}>${o.label}</option>`).join('');
    row.innerHTML = `<label>${label}</label><select>${optionsHtml}</select>`;
    const select = row.querySelector('select');
    // Set explicitly rather than relying solely on the `selected` HTML attribute parsed above — belt
    // and suspenders against any parser inconsistency in picking the right initially-selected option
    // out of an innerHTML-assigned string (harmless no-op when the attribute alone already got it right).
    select.value = value;
    select.addEventListener('change', (e) => {
      onSet(e.target.value);
      this.onChange();
    });
    this.el.appendChild(row);
  }

  // ---- Locations tab: bulk type/biome editor for the current multi-cell selection (Round 2, point 2 —
  // see LocationsController.selectedCellIndexes/setCellType/setCellBiome) ----

  _renderLocationsSelection() {
    const indexes = [...this.lc.selectedCellIndexes].sort((a, b) => a - b);
    if (indexes.length === 0) {
      this.el.innerHTML = '<div class="empty">Выберите ячейку на поле</div>';
      return;
    }
    this.el.innerHTML = `<h3>Ячейки (${indexes.length})</h3>`;
    // Bulk edit: applies the SAME new value to every currently-selected cell, one LocationsController
    // call (and its own separate undo entry) per cell — see setCellType/setCellBiome's own doc comments
    // for why that's intentional, not a missed "batch into one undo step" opportunity. Shows the FIRST
    // selected cell's current type/biome as the field's starting value — a multi-cell selection with
    // mixed current values has no single "current" to show; committing always re-applies to every
    // selected cell regardless of what was showing.
    const firstZone = this.lc.worldLayout.zoneForCell(indexes[0]);
    this._selectRow(
      'Тип',
      firstZone?.type ?? 'plain',
      ZONE_TYPES.map((t) => ({ value: t, label: t })),
      (value) => {
        for (const cellIndex of indexes) this.lc.setCellType(this.map, cellIndex, value, {});
      }
    );
    this._textRow('Биом', firstZone?.biome ?? '', (value) => {
      for (const cellIndex of indexes) this.lc.setCellBiome(this.map, cellIndex, value);
    });
  }

  // ---- City parameters — editable for a real, already-generated group, or defaulted for a city-typed
  // cell with nothing generated yet (Round 2, point 5 — replaces the retired #city-modal one-shot
  // generator entirely). Every field auto-commits (calls `commit` below) on its own 'change' event AND
  // on drag-scrub-end alike — no separate "apply all staged edits" step anymore: any single field edit
  // immediately regenerates the city from the form's current full state, the same
  // LocationsController.regenerateCity call this round reuses verbatim (first-generation and
  // regeneration are the SAME call, distinguished only by whether a group already exists — see
  // regenerateCity's own doc comment). The Regenerate button still exists as a no-field-changed manual
  // trigger, calling the exact same `commit`. ----

  _renderCityForm(cellIndex, group) {
    const map = this.map;
    const field = this.lc.getField(map);
    const cell = field.cells[cellIndex];
    // Reads from the WorldLayoutModel sidecar (the real source of truth as of this pass), not
    // group.cityParams — see setCityParams' own header. A correct, intended side effect: a PENDING
    // (not-yet-generated, group === null) city cell now pre-fills from whatever options were saved the
    // last time this cell's form was edited, instead of always resetting to bare defaults.
    const params = this.lc.worldLayout.zoneForCell(cellIndex)?.city ?? {};
    this.el.innerHTML = `<h3>${group ? 'Город' : 'Город (не сгенерирован)'}</h3>`;

    // `commit` is reassigned below once every field exists (it reads all of them) — every field wires
    // itself to `commitRef` (a stable indirection) rather than `commit` directly, since a field built
    // BEFORE the real `commit` is assigned would otherwise capture the placeholder. By the time any of
    // these actually fire (a real user interaction), `commit` has always already been reassigned — see
    // this method's own header for why auto-commit-per-field replaces the old single end-of-form button.
    let commit = () => {};
    const commitRef = () => commit();

    const nameInput = this._formTextRow('Название', params.name ?? 'City', commitRef);

    // Per-vertex wall distance, in pixels — one input per current cell-vertex count, same dynamic-
    // per-cell list shape the gate checkboxes below already use. Pre-filled from params.wallDistances[i]
    // when set, else the old single-`t` fraction of THAT vertex's own site-to-vertex length (matches
    // computeWallCorners' own fallback, so an unedited city's preview matches what Generate will do).
    const vertexCount = cell ? cell.points.length : 0;
    const wallDistances = params.wallDistances ?? [];
    const distRow = document.createElement('div');
    distRow.className = 'row';
    distRow.innerHTML = '<label>Стена: дистанция от центра (px), по вершинам</label>';
    const distList = document.createElement('div');
    distList.className = 'inspector-gates-list';
    const distInputs = [];
    for (let i = 0; i < vertexCount; i++) {
      const site = cell.site, v = cell.points[i];
      const len = Math.hypot(v.x - site.x, v.y - site.y);
      const itemLabel = document.createElement('label');
      itemLabel.className = 'drag-label';
      itemLabel.textContent = `#${i}`;
      itemLabel.title = `Вершина #${i} — тащите, чтобы менять`;
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '1';
      input.value = String(Math.round(Number.isFinite(wallDistances[i]) ? wallDistances[i] : len * DEFAULT_WALL_INSET));
      distList.appendChild(itemLabel);
      distList.appendChild(input);
      this._bindScrub(itemLabel, input, undefined, commitRef); // staged value, but scrub-end still auto-commits
      input.addEventListener('change', commitRef); // typed edit (not drag) — same auto-commit
      distInputs.push(input);
    }
    distRow.appendChild(distList);
    this.el.appendChild(distRow);

    const thicknessInput = this._formNumberRow('Толщина стены', params.wallThickness ?? DEFAULT_WALL_THICKNESS, { min: 1, step: 1 }, commitRef);
    const wallColorInput = this._formColorRow('Стена: цвет', params.wallColor || DEFAULT_WALL_COLOR, commitRef);
    const towersInput = this._formCheckboxRow('Башни на углах стены', !!params.towers, commitRef);
    const gateWidthInput = this._formNumberRow('Ворота: ширина зазора (px)', params.gateWidth ?? DEFAULT_GATE_WIDTH, { min: 0, step: 1 }, commitRef);

    // Gate checkboxes, one per current wall-corner (= cell vertex) count — same dynamic-per-cell list
    // the old #city-gates-list built (see the retired EditorController._renderCityGatesList). Checking
    // one no longer omits the whole edge — see gateWidthInput above, it leaves a gap of that width.
    const gateEdges = new Set(params.gateEdges ?? []);
    const gatesRow = document.createElement('div');
    gatesRow.className = 'row';
    gatesRow.innerHTML = '<label>Ворота (какие рёбра)</label>';
    const gatesList = document.createElement('div');
    gatesList.className = 'inspector-gates-list';
    const gateCheckboxes = [];
    for (let i = 0; i < vertexCount; i++) {
      const gateLabel = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = gateEdges.has(i);
      cb.addEventListener('change', commitRef);
      gateLabel.appendChild(cb);
      gateLabel.append(`#${i}`);
      gatesList.appendChild(gateLabel);
      gateCheckboxes.push(cb);
    }
    gatesRow.appendChild(gatesList);
    this.el.appendChild(gatesRow);

    const houseCountInput = this._formNumberRow('Дома: количество (по кругу вокруг площади)', params.houseCount ?? DEFAULT_HOUSE_COUNT, { min: 0, step: 1 }, commitRef);
    // Only these two fields seed a NEW house spot (houseSize) or the ring's shared base distance
    // (houseDistance, always authoritative for every spot) — per-spot size/offset fine-tuning lives on
    // each spot's own Inspector form instead (see _renderHouseSpotForm), not here.
    const houseDistanceInput = this._formNumberRow('Дома: дистанция от центра (px)', params.houseDistance ?? DEFAULT_HOUSE_DISTANCE, { min: 0, step: 1 }, commitRef);
    const houseSizeInput = this._formNumberRow('Дома: размер (px)', params.houseSize ?? DEFAULT_HOUSE_SIZE, { min: 1, step: 1 }, commitRef);

    // Named building slots (this pass) — optional; when at least one row has a name AND a positive
    // count, `buildings` becomes fully authoritative for the ring's count AND composition, overriding
    // houseCount above (see cityGenerator.js's own header). Editor-only labels — no tie to any real
    // game NPC/content data (see the align round's product brief). Same dynamic add/remove-row pattern
    // _renderZoneListForm's own POI list uses below (see this class's header for why that's the
    // established UX to reuse here rather than invent a new one), just two fields per row instead of five.
    const buildingsRow = document.createElement('div');
    buildingsRow.className = 'row';
    buildingsRow.innerHTML = '<label>Именные слоты построек (если заданы — заменяют «Дома: количество»)</label>';
    this.el.appendChild(buildingsRow);

    const buildingsList = document.createElement('div');
    buildingsList.className = 'inspector-poi-list';
    this.el.appendChild(buildingsList);

    const buildingRows = [];
    const addBuildingRow = (slotName = '', count = 1) => {
      const row = document.createElement('div');
      row.className = 'inspector-poi-row';
      row.innerHTML =
        '<input type="text" placeholder="Слот (например, builder_house)" class="building-slot">' +
        '<input type="number" placeholder="Количество" step="1" min="0" class="building-count">' +
        '<button type="button" class="poi-remove" title="Удалить слот">✕</button>';
      const slotInput = row.querySelector('.building-slot');
      const countInput = row.querySelector('.building-count');
      slotInput.value = slotName;
      countInput.value = count;
      for (const input of [slotInput, countInput]) input.addEventListener('change', commitRef);

      const entry = { slotInput, countInput };
      row.querySelector('.poi-remove').addEventListener('click', () => {
        buildingsList.removeChild(row);
        const i = buildingRows.indexOf(entry);
        if (i >= 0) buildingRows.splice(i, 1);
        commit();
      });
      buildingsList.appendChild(row);
      buildingRows.push(entry);
    };
    for (const [slotName, count] of Object.entries(params.buildings ?? {})) addBuildingRow(slotName, count);

    const addBuildingBtn = document.createElement('button');
    addBuildingBtn.textContent = '+ Слот постройки';
    addBuildingBtn.title = 'Добавить именной слот постройки';
    addBuildingBtn.addEventListener('click', () => {
      addBuildingRow();
      commit();
    });
    this.el.appendChild(addBuildingBtn);

    const plazaColorInput = this._formColorRow('Площадь: цвет', params.plazaColor || DEFAULT_PLAZA_COLOR, commitRef);
    const plazaPavementColorInput = this._formColorRow('Площадь: цвет покрытия', params.plazaPavementColor || DEFAULT_PLAZA_PAVEMENT_COLOR, commitRef);
    const outskirtsColorInput = this._formColorRow('Окрестности за стеной: цвет', params.outskirtsColor || DEFAULT_OUTSKIRTS_COLOR, commitRef);

    commit = () => {
      // Only rows with BOTH a non-blank slot name and a positive count survive — matches
      // _renderZoneListForm's own "trim/validate on commit, not on keystroke" style just below. Omit
      // the whole `buildings` key entirely when the resulting map is empty, per this repo's own "no
      // zero/default values in JSON tables" convention (see e.g. MapModel.addGrid's optional `color`).
      const buildingsEntries = buildingRows
        .map((r) => ({ name: r.slotInput.value.trim(), count: Math.max(0, Math.round(Number(r.countInput.value) || 0)) }))
        .filter((e) => e.name && e.count > 0);
      const newBuildings = Object.fromEntries(buildingsEntries.map((e) => [e.name, e.count]));

      const newParams = {
        name: nameInput.value || 'City',
        wallDistances: distInputs.map((input) => Math.max(0, Number(input.value) || 0)),
        wallThickness: Number(thicknessInput.value) || DEFAULT_WALL_THICKNESS,
        wallColor: wallColorInput.value,
        towers: towersInput.checked,
        gateWidth: Math.max(0, Number(gateWidthInput.value) || 0),
        gateEdges: gateCheckboxes.map((cb, i) => (cb.checked ? i : -1)).filter((i) => i >= 0),
        houseCount: Math.max(0, Math.round(Number(houseCountInput.value) || 0)),
        houseDistance: Number(houseDistanceInput.value) || DEFAULT_HOUSE_DISTANCE,
        houseSize: Number(houseSizeInput.value) || DEFAULT_HOUSE_SIZE,
        ...(Object.keys(newBuildings).length > 0 ? { buildings: newBuildings } : {}),
        plazaColor: plazaColorInput.value,
        plazaPavementColor: plazaPavementColorInput.value,
        outskirtsColor: outskirtsColorInput.value,
      };
      const newGroup = this.lc.regenerateCity(map, cellIndex, newParams);
      if (newGroup) this.tools.selectShape(newGroup.id);
      this.onChange();
    };

    const actions = document.createElement('div');
    actions.className = 'actions';

    const genBtn = document.createElement('button');
    genBtn.className = 'btn primary';
    genBtn.textContent = group ? 'Регенерировать' : 'Сгенерировать';
    genBtn.addEventListener('click', () => commit());
    actions.appendChild(genBtn);

    if (group) {
      const deleteBtn = document.createElement('button');
      deleteBtn.textContent = 'Удалить город';
      deleteBtn.title = GENERATOR_TYPES.city.deleteTitle;
      deleteBtn.addEventListener('click', () => {
        if (this._confirm(cityDeleteConfirmMessage(group))) {
          this.tools.deleteGroup(group.id);
          this.onChange();
        }
      });
      actions.appendChild(deleteBtn);
    }

    this.el.appendChild(actions);
  }

  // ---- Zone-list (glade/farmland/pasture/plain) parameters — Round 3 built this for Glade only (as
  // _renderGladeForm); this pass generalizes it to all 4 POI-list-bearing types (see the map-editor
  // world-layout-options brief / WorldLayoutModel's POIS_ZONE_TYPES). Mirrors the City form's own "list
  // of things + auto-commit on any change" pattern above: an author adds/edits/removes POI rows, each
  // edit (and add/remove) immediately re-runs the matching type's generator via `commit` below (see
  // the `regenerate` lookup), which reuses LocationsController.regenerate<Type> verbatim —
  // first-generation and regeneration are the SAME call, distinguished only by whether a group already
  // exists (see _regenerateZoneList's own doc comment). The Regenerate button still exists as a
  // no-field-changed manual trigger, calling the exact same `commit`. Numeric POI fields don't get the
  // drag-scrub treatment other numeric fields in this panel do — this compact placeholder-only row
  // layout has no room for a per-field drag-label.
  //
  // Farmland/pasture additionally get an owner-city picker ABOVE the POI list (see
  // _renderOwnerPicker) — a separate, immediate call (LocationsController.setZoneOwner) that does NOT
  // go through this form's commit/regenerate flow, per this pass's design: `ownerCellIndex` is a pure
  // relationship field with zero effect on generated output. ----

  _renderZoneListForm(cellIndex, group, zoneType) {
    const map = this.map;
    const label = ZONE_LIST_LABELS[zoneType];
    const pois = this.lc.worldLayout.zoneForCell(cellIndex)?.pois ?? [];
    this.el.innerHTML = `<h3>${group ? label.name : `${label.name} (${label.notGenerated})`}</h3>`;

    if (zoneType === 'farmland' || zoneType === 'pasture') this._renderOwnerPicker(cellIndex);

    // See _renderCityForm's own comment on this indirection — `commit` (the real implementation) is
    // only assigned once every row-building helper below exists to read from.
    let commit = () => {};
    const commitRef = () => commit();

    const listContainer = document.createElement('div');
    listContainer.className = 'inspector-poi-list';
    this.el.appendChild(listContainer);

    // Each row's own {id, ...Input} refs — read together by `commit` below on every auto-commit.
    const rows = [];
    const addRow = (poi = {}) => {
      const row = document.createElement('div');
      row.className = 'inspector-poi-row';
      row.innerHTML =
        '<input type="text" placeholder="Тип" class="poi-type">' +
        '<input type="text" placeholder="Шаблон" class="poi-template">' +
        '<input type="number" placeholder="X" step="1" class="poi-x">' +
        '<input type="number" placeholder="Y" step="1" class="poi-y">' +
        '<input type="number" placeholder="Размер (0 = точка)" step="1" min="0" class="poi-size">' +
        '<button type="button" class="poi-remove" title="Удалить POI">✕</button>';
      const poiTypeInput = row.querySelector('.poi-type');
      const templateInput = row.querySelector('.poi-template');
      const xInput = row.querySelector('.poi-x');
      const yInput = row.querySelector('.poi-y');
      const sizeInput = row.querySelector('.poi-size');
      poiTypeInput.value = poi.poiType ?? '';
      templateInput.value = poi.template ?? '';
      xInput.value = poi.x ?? 0;
      yInput.value = poi.y ?? 0;
      sizeInput.value = poi.size ?? 0;
      for (const input of [poiTypeInput, templateInput, xInput, yInput, sizeInput]) {
        input.addEventListener('change', commitRef);
      }

      const entry = { id: poi.id ?? crypto.randomUUID(), poiTypeInput, templateInput, xInput, yInput, sizeInput };
      row.querySelector('.poi-remove').addEventListener('click', () => {
        listContainer.removeChild(row);
        const i = rows.indexOf(entry);
        if (i >= 0) rows.splice(i, 1);
        commit();
      });
      listContainer.appendChild(row);
      rows.push(entry);
    };
    for (const poi of pois) addRow(poi);

    const addBtn = document.createElement('button');
    addBtn.textContent = '+ POI';
    addBtn.title = 'Добавить точку интереса';
    addBtn.addEventListener('click', () => {
      addRow();
      commit();
    });
    this.el.appendChild(addBtn);

    // Type -> LocationsController call lookup — the one place this form picks which of the 4 thin
    // regenerate* wrappers to drive, instead of hardcoding glade's own call.
    const regenerate = {
      glade: (m, c, p) => this.lc.regenerateGlade(m, c, p),
      farmland: (m, c, p) => this.lc.regenerateFarmland(m, c, p),
      pasture: (m, c, p) => this.lc.regeneratePasture(m, c, p),
      plain: (m, c, p) => this.lc.regeneratePlain(m, c, p),
    };

    commit = () => {
      const newPois = rows.map((r) => {
        const template = r.templateInput.value.trim();
        return {
          id: r.id,
          poiType: r.poiTypeInput.value.trim() || DEFAULT_POI_TYPE,
          x: Math.round(Number(r.xInput.value) || 0),
          y: Math.round(Number(r.yInput.value) || 0),
          size: Math.round(Number(r.sizeInput.value) || 0),
          ...(template ? { template } : {}),
        };
      });
      const newGroup = regenerate[zoneType](map, cellIndex, newPois);
      if (newGroup) this.tools.selectShape(newGroup.id);
      this.onChange();
    };

    const actions = document.createElement('div');
    actions.className = 'actions';

    const genBtn = document.createElement('button');
    genBtn.className = 'btn primary';
    genBtn.textContent = group ? 'Регенерировать' : 'Сгенерировать';
    genBtn.addEventListener('click', () => commit());
    actions.appendChild(genBtn);

    if (group) {
      const spec = GENERATOR_TYPES[zoneType];
      const deleteBtn = document.createElement('button');
      deleteBtn.textContent = `Удалить ${label.accusative}`;
      deleteBtn.title = spec.deleteTitle;
      deleteBtn.addEventListener('click', () => {
        if (this._confirm(spec.confirmMessage(group))) {
          this.tools.deleteGroup(group.id);
          this.onChange();
        }
      });
      actions.appendChild(deleteBtn);
    }

    this.el.appendChild(actions);
  }

  // Farmland/pasture-only owner picker (this pass — see this method's caller's own header) — a <select>
  // listing every cell currently typed 'city' in the world layout, plus an explicit "none" option,
  // defaulting to this cell's own current ownerCellIndex. Committing calls LocationsController.
  // setZoneOwner directly — deliberately NOT through this form's POI-list `commit` (see the caller's
  // header for why this field skips the regenerate/undo machinery entirely).
  _renderOwnerPicker(cellIndex) {
    const zones = this.lc.worldLayout.zones;
    const cityOptions = Object.entries(zones)
      .filter(([, zone]) => zone?.type === 'city')
      .map(([idx, zone]) => ({ value: idx, label: `#${idx}${zone.city?.name ? ` — ${zone.city.name}` : ''}` }));
    const current = this.lc.worldLayout.zoneForCell(cellIndex)?.ownerCellIndex;
    this._selectRow(
      'Владелец (город)',
      current !== null && current !== undefined ? String(current) : '',
      [{ value: '', label: '— нет —' }, ...cityOptions],
      (value) => this.lc.setZoneOwner(this.map, cellIndex, value ? Number(value) : null)
    );
  }

  // "Staged" form fields, unlike _textRow/_numberRow/_colorRow above (which commit through an `onSet`
  // supplied per-field, straight into a live shape) — a generator form (city/zone-list) has no single
  // shape to commit into, so every field here instead takes an optional `onCommit`, called on the
  // field's own 'change' (and, for number fields, on drag-scrub-end too) — the CALLER (_renderCityForm,
  // the only remaining user of these _form*Row helpers) is the one that reads every field's current
  // value together and re-runs the whole generator, `onCommit` is just "something changed, re-run it
  // now" with no value of its own to pass.
  _formRow(label, inputHtml, onCommit) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<label>${label}</label>${inputHtml}`;
    const input = row.querySelector('input');
    if (onCommit) input.addEventListener('change', onCommit);
    this.el.appendChild(row);
    return input;
  }

  _formTextRow(label, value, onCommit) {
    return this._formRow(label, `<input type="text" value="${value}">`, onCommit);
  }

  // Unlike the other staged _form*Row helpers, this one builds its own row directly (not via _formRow)
  // so its label can carry the same `drag-label`/_bindScrub wiring _numberRow's live fields use — see
  // this class's own header note that every numeric field in this panel shares one input class/behavior.
  _formNumberRow(label, value, attrs = {}, onCommit) {
    const attrStr = Object.entries(attrs)
      .map(([k, v]) => `${k}="${v}"`)
      .join(' ');
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<label class="drag-label">${label}</label><input type="number" ${attrStr} value="${value}">`;
    const input = row.querySelector('input');
    // staged — no onSet, but onCommit (if given) still fires both on a typed+blurred edit and on
    // drag-scrub-end (see _bindScrub's own header for why scrub needs its own separate onDone hook).
    this._bindScrub(row.querySelector('label'), input, undefined, onCommit);
    if (onCommit) input.addEventListener('change', onCommit);
    this.el.appendChild(row);
    return input;
  }

  // Same hex-field-plus-native-swatch approach as _colorRow above, and the same reason the swatch's
  // 'input' event must never call onCommit directly (see that method's own header for the real root
  // cause) — not built on _formRow since that helper only wires/returns a single input; this needs the
  // hex field and swatch kept in local sync too. Returns the hex text input — same contract _formRow's
  // callers already rely on (read `.value` off the returned element, e.g. `wallColorInput.value`).
  _formColorRow(label, value, onCommit) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<label>${label}</label><input type="text" class="hex-input" value="${value}" maxlength="7" spellcheck="false"><input type="color" class="hex-swatch" value="${value}">`;
    const hexInput = row.querySelector('.hex-input');
    const swatch = row.querySelector('.hex-swatch');
    swatch.addEventListener('input', (e) => { hexInput.value = e.target.value; }); // local sync only — no commit while the picker is still open
    if (onCommit) {
      hexInput.addEventListener('change', onCommit);
      swatch.addEventListener('change', (e) => { hexInput.value = e.target.value; onCommit(); });
    }
    this.el.appendChild(row);
    return hexInput;
  }

  _formCheckboxRow(label, checked, onCommit) {
    const input = this._formRow(label, '<input type="checkbox">', onCommit);
    input.checked = checked;
    return input;
  }
}
