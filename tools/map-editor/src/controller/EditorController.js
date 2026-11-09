import { MapModel } from '../model/MapModel.js';
import { CameraModel } from '../model/CameraModel.js';
import { ToolController } from './ToolController.js';
import { InputController } from './InputController.js';
import { CanvasView } from '../view/CanvasView.js';
import { ToolbarView } from '../view/ToolbarView.js';
import { InspectorView } from '../view/InspectorView.js';
import { TreeView } from '../view/TreeView.js';
import { GameplayTreeAdapter } from '../view/GameplayTreeAdapter.js';
import { LocationsTreeAdapter } from '../view/LocationsTreeAdapter.js';
import { LocationsController } from '../locations/LocationsController.js';
import { MapIO } from '../io/MapIO.js';
import { bakeNavMesh } from '../navmesh/bakeNavMesh.js';
import { bakeObstacles } from '../navmesh/bakeObstacles.js';
import { compileMap } from '../navmesh/compileMap.js';
import { compileClientMap } from '../navmesh/compileClientMap.js';
import { DecorRegistryError } from '../model/decorRegistry.js';

// V1 has one active map per server (mirrors server/src/Data/WorldConfig.cs's DefaultMapId) — the
// editor auto-loads it on startup instead of opening blank every time.
const DEFAULT_MAP_ID = 'hearthfield';

/** Top-level orchestrator: owns MapModel + wires every controller/view together. */
export class EditorController {
  constructor(canvas) {
    this.canvas = canvas;
    this.map = new MapModel();
    this.decorRegistry = null; // the public decor registry once start() has fetched it (null when it could not be loaded, see decorRegistryError)
    this.decorRegistryError = null;
    this.camera = new CameraModel();
    this.tools = new ToolController(this.map, () => this._onModelChange());
    this.locationsController = new LocationsController(() => this._onModelChange());
    this.tools.onLocationsClick = (pt, modifiers) => this.locationsController.handleCanvasClick(pt, this.map, modifiers);
    // The Location tab is gated + clipped by the active location (see Part 4 of the map-editor
    // city-generation brief) — same wiring idiom as onLocationsClick above, just bound to
    // LocationsController.canEditAt instead of handleCanvasClick.
    this.tools.canEditLocation = (pt) => this.locationsController.canEditAt(this.map, pt);
    // Object cell-membership (see the map-editor city-generation brief's follow-up round) — same
    // wiring idiom, bound to LocationsController.cellIndexAt so ToolController can stamp `cellIndex`
    // onto newly created/moved Gameplay shapes.
    this.tools.cellIndexAtLocation = (pt) => this.locationsController.cellIndexAt(this.map, pt);
    // The decor registry (fetched in start()) is read by the hit test, the canvas and the inspector through the same getter.
    const decorTypes = () => this.decorRegistry?.decorTypes ?? null;
    this.tools.decorTypes = decorTypes;

    this.canvasView = new CanvasView(canvas, this.camera, this.map, this.tools, this.locationsController);
    this.canvasView.decorTypes = decorTypes;
    this.inspector = new InspectorView(document.getElementById('inspector'), this.map, this.tools, this.locationsController, () => this._onModelChange());
    this.inspector.decorTypes = decorTypes;
    // One shared tree-rendering component (see TreeView's own header comment) fed by two per-tab
    // adapters (Round 3 retired the old third Visual adapter — its content folded into
    // GameplayTreeAdapter, see that file's own header comment) — each adapter is the only place that
    // knows its own tab's domain concepts (shape kind, cell/city/glade nesting, the location list);
    // TreeView itself never branches on any of them.
    this.tree = new TreeView(document.getElementById('layers'), () => this._onModelChange());
    this.gameplayAdapter = new GameplayTreeAdapter(this.map, this.tools, this.locationsController);
    this.locationsAdapter = new LocationsTreeAdapter(this.map, this.locationsController);

    this.input = new InputController(canvas, this.camera, this.tools, () => this.render(), this.locationsController);

    this.toolbar = new ToolbarView({
      onToolChange: (tool) => this._onToolChange(tool),
      onViewChange: (view) => this._onViewChange(view),
      onSaveAll: (padding) => this._onSaveAll(padding),
      onColorChange: (color) => this.tools.setPendingColor(color),
      onGridCellSizeChange: (cellSize) => this.tools.setPendingGridCellSize(cellSize),
      onRoadWidthChange: (width) => this.tools.setPendingRoadWidth(width),
      onMapFieldChange: (fields) => Object.assign(this.map, fields),
      onToggleBaked: (show) => {
        this.canvasView.showBaked = show;
        this.render();
      },
      onRerollVoronoi: () => {
        this.locationsController.reroll(this.map);
      },
      onWorldCellSizeChange: (cellSize) => {
        this.locationsController.worldLayout.cellSize = cellSize;
        this.locationsController.reroll(this.map);
      },
    });
    this.toolbar.setMapFields(this.map);
    this.toolbar.setWorldCellSize(this.locationsController.worldLayout.cellSize);
    this.tools.setPendingColor(document.getElementById('zone-color-input').value);

    this._resizeCanvasToContainer();
    window.addEventListener('resize', () => this._resizeCanvasToContainer());
    this._bindInspectorResize();

    this._zoneModal = document.getElementById('zone-modal');
    document.getElementById('zone-modal-ok').addEventListener('click', () => this._confirmZoneTool());

    this._pointModal = document.getElementById('point-modal');
    document.getElementById('point-modal-ok').addEventListener('click', () => this._confirmPointTool());
  }

  async start() {
    const defaultMap = await MapIO.loadDefault(DEFAULT_MAP_ID);
    if (defaultMap) this._applyLoadedMap(defaultMap);
    // The public decor registry (shared/maps/decor_registry.json): decor footprints are drawn from it and a map with decor cannot be compiled without it.
    ({ registry: this.decorRegistry, error: this.decorRegistryError } = await MapIO.loadDecorRegistry());
    await this.locationsController.start(); // loads the Locations tab's persisted world-layout.json, if any
    this.toolbar.setWorldCellSize(this.locationsController.worldLayout.cellSize);
    this.render();
  }

  render() {
    this.canvasView.render();
    this.inspector.render();
    // One adapter per tab, feeding the single shared TreeView (see its own header comment) — only one
    // renders per frame, same "only one #layers owner per frame" contract the old LayersView/
    // LocationsPanelView pair had, just resolved by picking an adapter instead of picking a view class.
    this.tree.render(this._treeAdapterForView().buildNodes());
    // Part 4 (map-editor city-generation brief): keep the Location tab button's disabled state in sync
    // with the active location on every render, not just on LocationsController's own onChange.
    this.toolbar.setLocationGating(this.locationsController.canEdit());
  }

  _onModelChange() {
    this.render();
  }

  _onToolChange(tool) {
    if (tool === 'zone') {
      this._zoneModal.classList.remove('hidden');
      return; // actual tool switch happens in _confirmZoneTool
    }
    if (tool === 'point') {
      this._pointModal.classList.remove('hidden');
      return; // actual tool switch happens in _confirmPointTool
    }
    this.tools.setTool(tool);
    this.render();
  }

  // Which per-tab tree adapter feeds the shared TreeView this render (see TreeView's own header
  // comment) — one small switch instead of a second view-picking mechanism living somewhere else.
  _treeAdapterForView() {
    if (this.tools.view === 'locations') return this.locationsAdapter;
    return this.gameplayAdapter;
  }

  _onViewChange(view) {
    this.tools.setView(view);
    // The Location/World tabs' toolbar rows hold a different set of buttons/groups (see index.html's
    // #view-gameplay vs #view-locations) and #toolbar wraps, so switching tabs can change the toolbar's
    // own rendered height — which, since #workspace/the canvas are both `flex: 1` below it, changes
    // how much vertical space the canvas actually gets on screen. Without re-syncing canvas.width/
    // height (the internal pixel buffer CameraModel's transform math is expressed in) to that new
    // size, the browser silently stretches the stale buffer to fit the new CSS box — rendering still
    // looks plausible, but every click's screen->world conversion (InputController, via
    // getBoundingClientRect()) is now off by that same stretch factor: zero at the canvas's own
    // top-left corner, growing the further from it a click lands. _resizeCanvasToContainer() re-reads
    // the canvas's current box and re-renders, keeping the two in sync.
    this._resizeCanvasToContainer();
  }

  _confirmZoneTool() {
    const name = document.getElementById('zone-name-input').value || 'Zone';
    const kind = document.getElementById('zone-kind-input').value || 'Generic';
    this.tools.setPendingZoneInfo(name, kind);
    this.tools.setTool('zone');
    this._zoneModal.classList.add('hidden');
  }

  // Unlike _confirmZoneTool, this only sets the info once — the point tool commits on the very
  // first click (no multi-vertex draft), so name/kind must already be pending before that click.
  // Placing several points of the same kind in a row means clicking the toolbar button once
  // reuses the same modal answer for the tool's whole session (see ToolController._placePoint).
  _confirmPointTool() {
    const name = document.getElementById('point-name-input').value || 'Point';
    const kind = document.getElementById('point-kind-input').value || 'Home';
    this.tools.setPendingPointInfo(name, kind);
    this.tools.setTool('point');
    this._pointModal.classList.add('hidden');
  }

  // The editor only ever has one map (see DEFAULT_MAP_ID above) and one destination for it — this is
  // the single action that replaces the old separate Bake All / Save / Compile / Compile Client buttons
  // (each of which used to need its own click, and Compile/Compile Client used to prompt a native
  // "Save As" file picker every time instead of writing to the map's own known folder). One click now:
  // (re)bakes the walkable navmesh + merged/colored bakedObstacles from the map's CURRENT content, then
  // writes the raw editor JSON + both compiled formats, all to shared/maps/<mapId>/ via the same silent
  // PUT MapIO.save already used (see MapIO.js — saveCompiled/saveClientCompiled now match it).
  _onSaveAll(padding) {
    // A map with decor is compiled against the decor registry (the footprints are what the navmesh and the sight layer see of it): without it, or
    // with a decor type it lacks, nothing is baked and nothing is written — a silent empty footprint would publish a wrong navmesh.
    const options = this._compileOptions();
    if (!options) return;
    this.map.navMeshPadding = padding;
    // The walkable base is the UNION of the active location's own assigned Voronoi cells, not a
    // map-wide rectangle (which no longer exists as a concept at all — see MapModel's own header) — see
    // bakeNavMesh.js's own updated header for the "cells first, then punch obstacle holes in that"
    // contract. Same cell polygons feed both the editor's own live-preview bake below AND compileMap's
    // server-side bake a few lines down — one source of truth, read once.
    const cellPolygons = this.locationsController.assignedCellPolygons(this.map);
    let compiled;
    try {
      this.map.navMesh = bakeNavMesh(this.map, padding, cellPolygons, options);
      // Must run BEFORE compileClientMap below: client.json carries a copy of map.bakedObstacles (compileClientMap.js), so compiling first would write the previous bake.
      this.map.bakedObstacles = bakeObstacles(this.map);
      compiled = { server: compileMap(this.map, cellPolygons, options), client: compileClientMap(this.map, cellPolygons) };
    } catch (err) {
      if (!(err instanceof DecorRegistryError)) throw err;
      this.render();
      alert(`Save & Bake stopped, nothing was written: ${err.message}`);
      return;
    }
    // Deliberately does NOT force "Show Baked" on — it defaults off and stays off unless the author
    // opts in, even right after a fresh bake (see CanvasView.showBaked's own comment).
    this.render();

    MapIO.save(this.map);
    MapIO.saveCompiled(this.map.mapId, compiled.server);
    MapIO.saveClientCompiled(this.map.mapId, compiled.client);
  }

  // The options compileMap/bakeNavMesh take: the decor types of the registry, only when the map has decor. Null (after telling the user) when the
  // map has decor but the registry could not be loaded.
  _compileOptions() {
    if (this.map.decor.length === 0) return {};
    if (!this.decorRegistry) {
      alert(`Save & Bake stopped, nothing was written: this map has decor, and the decor registry could not be loaded (${this.decorRegistryError ?? 'not loaded yet'}).`);
      return null;
    }
    return { decorTypes: this.decorRegistry.decorTypes };
  }

  _applyLoadedMap(loaded) {
    this.map.mapId = loaded.mapId;
    this.map.name = loaded.name;
    this.map.navMeshPadding = loaded.navMeshPadding;
    this.map.obstacleRects = loaded.obstacleRects;
    this.map.obstaclePolygons = loaded.obstaclePolygons;
    this.map.grids = loaded.grids ?? [];
    this.map.zones = loaded.zones;
    this.map.points = loaded.points;
    this.map.decor = loaded.decor ?? [];
    this.map.colorZones = loaded.colorZones;
    this.map.navMesh = loaded.navMesh;
    this.map.bakedObstacles = loaded.bakedObstacles;
    this.map.groups = loaded.groups ?? [];
    this.tools.selectedId = null;
    this.tools.clearUndo(); // an undo entry from before a map swap refers to shapes that no longer apply
    // Same reasoning for LocationsController's own decoupled undo stack (see its header comment) — a
    // pending cityRegenerate entry in particular carries group/shape ids from the map instance just
    // replaced above, which no longer mean anything against the freshly loaded content.
    this.locationsController.clearUndo();
    this.toolbar.setMapFields(this.map);
  }

  _resizeCanvasToContainer() {
    // Canvas is `flex: 1` in CSS (see style.css), so its own rect already excludes both fixed-width
    // side panels (#layers, #inspector) — read it directly rather than computing from the parent.
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(100, Math.floor(rect.width));
    this.canvas.height = Math.max(100, Math.floor(rect.height));
    this.render();
  }

  // Drag-resizes #inspector via #inspector-resize-handle (see index.html/style.css). Same Pointer
  // Events + setPointerCapture-on-document.documentElement idiom InspectorView._bindScrub already
  // uses (see that method's own header comment) — capturing on a stable element, not the handle
  // itself, is what lets the drag keep tracking anywhere on screen (including off the panel/over the
  // canvas) for the whole gesture, not just while the cursor stays over a few-pixel-wide handle.
  _bindInspectorResize() {
    const MIN_WIDTH = 200;
    const MAX_WIDTH = 640;
    const handle = document.getElementById('inspector-resize-handle');
    const inspectorEl = document.getElementById('inspector');

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const capture = document.documentElement;
      capture.setPointerCapture(e.pointerId);
      handle.classList.add('resizing');
      const startX = e.clientX;
      const startWidth = inspectorEl.getBoundingClientRect().width;

      const onPointerMove = (moveEvent) => {
        // Dragging left (negative delta) widens the panel, since it's pinned to the right edge.
        const next = Math.round(startWidth - (moveEvent.clientX - startX));
        inspectorEl.style.width = `${Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, next))}px`;
        this._resizeCanvasToContainer(); // keeps the canvas's own pixel buffer in sync live, same reasoning as window resize
      };
      const onPointerUp = () => {
        capture.releasePointerCapture(e.pointerId);
        capture.removeEventListener('pointermove', onPointerMove);
        capture.removeEventListener('pointerup', onPointerUp);
        handle.classList.remove('resizing');
      };
      capture.addEventListener('pointermove', onPointerMove);
      capture.addEventListener('pointerup', onPointerUp);
    });
  }
}
