import { rectToPolygon, gridDimensions, gridCellPolygon, gridLocalToWorld } from '../navmesh/geometry.js';
import { triangulatePolygon } from '../navmesh/triangulate.js';
import { decorFootprintPolygon, effectiveDecorFlags } from '../navmesh/decorFootprint.js';
import { groundPaintOrder } from '../model/MapModel.js';

/**
 * Renders the map editor canvas. Unlike the game client's CanvasView (raw world coords, no
 * transform), this one applies CameraModel's pan/zoom via ctx.setTransform each frame, so all
 * drawing below is still expressed in plain world coordinates.
 */
export class CanvasView {
  constructor(canvas, camera, mapModel, tools, locationsController) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.camera = camera;
    this.map = mapModel;
    this.tools = tools;
    this.locations = locationsController;
    // Gates BOTH the navmesh overlay AND bakedObstacles' colored rendering — "Show Baked" in the
    // toolbar (see ToolbarView/index.html's #toggle-baked), off by default: neither is authored content,
    // both are derived "Save & Bake" output an author only wants to see on demand, not by default.
    this.showBaked = false;
    // The decor registry's id -> type table (EditorController wires it), or a function returning null when it is not loaded: with it a decor object is drawn with its
    // footprint ring and its type's base colour, without it as a bare marker.
    this.decorTypes = () => null;
  }

  render() {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#1e1e22';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    this.camera.applyTransform(ctx);

    const view = this.tools.view;
    const gameplay = view === 'gameplay';
    const locations = view === 'locations';

    this._drawMapBounds();
    this._drawGrid();
    if (this.showBaked && gameplay) this._drawNavMesh();
    if (gameplay) this._drawZones();
    if (gameplay) this._drawPoints();
    if (gameplay) this._drawDecor();
    // Round 3 retired the old separate Visual tab (folded into this one, the Location tab — see
    // ToolController's header comment) — colorZones/obstacles/grids/bakedObstacles now draw at full
    // opacity together whenever this IS the active tab, same as zones/points above; on the World
    // (Locations) tab they still draw dimmed, purely as spatial reference, same as before.
    this._drawColorZones(gameplay ? 1 : 0.15);
    this._drawObstacles(gameplay ? 1 : 0.15);
    this._drawGrids(gameplay ? 1 : 0.15);
    // bakedObstacles is derived "Save & Bake" output, same as the navmesh overlay above — only shown at
    // all when "Show Baked" is on (see this.showBaked's own comment), and even then only on this tab
    // (no dimmed spatial-reference showing on the World tab, same as before Round 3). When shown, it's
    // drawn last (on top of colorZones/obstacles/grids) so it reads at full color over everything else.
    if (this.showBaked && gameplay) this._drawBakedObstacles();
    if (locations) this._drawVoronoi();
    this._drawDraft();
    this._drawSelection();
  }

  // Locations-tab-only overlay — see src/locations/voronoi.js's header comment. The field itself (and
  // its cache-invalidation on seed/map-size change) is owned by LocationsController, since assigning
  // named locations to cells (see ToolController's onLocationsClick) needs the exact same field this
  // draws — one cache, not two independently-computed copies that could drift out of sync.
  _drawVoronoi() {
    const ctx = this.ctx;
    const { bounds, sites, cells } = this.locations.getField(this.map);
    const { worldLayout } = this.locations;

    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 2 / this.camera.zoom;
    ctx.strokeRect(bounds.minX, bounds.minY, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);

    cells.forEach((cell, index) => {
      if (cell.points.length < 3) return;
      this._pathFor(cell.points);
      const locationId = worldLayout.locationIdForCell(index);
      const c = this._centroid(cell.points);
      if (locationId) {
        // Assigned cells are drawn solid, in the location's own color, with its name overlaid — this
        // is the "designated" state an author is actively building up, so it needs to read clearly on
        // top of the unassigned cells' faint per-site coloring below.
        const color = this.locations.colorForLocation(locationId);
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.45;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5 / this.camera.zoom;
        ctx.stroke();
        const location = worldLayout.locationById(locationId);
        // Cell index prefixed onto the location's own name — an author needs the raw index to reason
        // about/debug cell assignment (e.g. against LocationsController's own index-keyed data), not
        // just which location a cell belongs to.
        if (location) this._label(`#${index} ${location.name}`, c.x, c.y, '#fff');
      } else {
        // Unassigned: just a faint per-site hue so the tessellation itself stays visible without
        // implying any of it has been designated yet. Hashed off the site's own coordinates so a given
        // cell's color stays stable across re-renders instead of looking random every frame.
        const hue = Math.abs(cell.site.x * 928371 + cell.site.y * 6151) % 360;
        ctx.fillStyle = `hsla(${hue}, 55%, 50%, 0.22)`;
        ctx.fill();
        ctx.strokeStyle = `hsla(${hue}, 55%, 65%, 0.8)`;
        ctx.lineWidth = 1.5 / this.camera.zoom;
        ctx.stroke();
        this._label(`#${index}`, c.x, c.y, 'rgba(255,255,255,0.55)');
      }
    });

    // Roads + zone-kind overlays (city icons, farmland/pasture tint + ownership lines) are drawn on
    // top of the per-cell location fill above — additive to it, not a restructure of it — since a
    // location grouping and a cell's zone-kind are orthogonal (see WorldLayoutModel's header comment).
    this._drawRoads();
    this._drawZoneKinds(cells);
    this._drawCellSelection(cells);

    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    for (const site of sites) {
      ctx.beginPath();
      ctx.arc(site.x, site.y, 4 / this.camera.zoom, 0, Math.PI * 2);
      ctx.fill();
    }

  }

  // Road network overlay — see LocationsController.getRoads/worldGraph.js's computeRoads: a polyline
  // per Minimum-Spanning-Tree edge between city-kind cells, threaded through the midpoint of every
  // Voronoi border its shortest path crosses. Never persisted/hand-authored — recomputed here on
  // demand, same as the field itself (see LocationsController.getField's own caching).
  _drawRoads() {
    const ctx = this.ctx;
    const roads = this.locations.getRoads(this.map);
    ctx.strokeStyle = 'rgba(216,184,120,0.85)';
    ctx.lineWidth = 3 / this.camera.zoom;
    ctx.setLineDash([10 / this.camera.zoom, 6 / this.camera.zoom]);
    for (const road of roads) {
      this._pathFor(road.waypoints, false);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // City/farmland/pasture overlays — orthogonal to (drawn on top of) the location-assignment fill in
  // the cells.forEach loop above: a city icon sized by tier, and a thin line from a farmland/pasture
  // cell to its owning city (when it has one). See WorldLayoutModel.zones (`type`, not `kind` — see its
  // header comment for the type/biome split) / LocationsController.setCellType.
  _drawZoneKinds(cells) {
    const ctx = this.ctx;
    const { worldLayout } = this.locations;
    const zoneCellIndexes = Object.keys(worldLayout.zones);

    // Ownership lines first so city icons/labels draw on top of them, not the other way around.
    for (const cellIndex of zoneCellIndexes) {
      const zone = worldLayout.zones[cellIndex];
      if ((zone.type !== 'farmland' && zone.type !== 'pasture') || zone.ownerCellIndex == null) continue;
      const cell = cells[cellIndex];
      const owner = cells[zone.ownerCellIndex];
      if (!cell || !owner) continue;
      ctx.strokeStyle = this.locations.colorForZoneType(zone.type);
      ctx.lineWidth = 1.5 / this.camera.zoom;
      ctx.beginPath();
      ctx.moveTo(cell.site.x, cell.site.y);
      ctx.lineTo(owner.site.x, owner.site.y);
      ctx.stroke();
    }

    for (const cellIndex of zoneCellIndexes) {
      const zone = worldLayout.zones[cellIndex];
      const cell = cells[cellIndex];
      if (!cell) continue;

      if (zone.type === 'farmland' || zone.type === 'pasture' || zone.type === 'glade') {
        ctx.fillStyle = this.locations.colorForZoneType(zone.type);
        ctx.globalAlpha = 0.35;
        this._pathFor(cell.points);
        ctx.fill();
        ctx.globalAlpha = 1;
      } else if (zone.type === 'city') {
        const color = this.locations.colorForZoneType('city');
        const radius = (6 + zone.city.tier * 3) / this.camera.zoom;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cell.site.x, cell.site.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#3a2a10';
        ctx.lineWidth = 1.5 / this.camera.zoom;
        ctx.stroke();
        this._label(`${zone.city.name} (T${zone.city.tier})`, cell.site.x, cell.site.y - radius - 6 / this.camera.zoom, color);
      }
    }
  }

  // Click-to-select highlight (see LocationsController.selectCell) — a bright dashed outline on top of
  // every other Voronoi overlay, so a multi-selection reads clearly regardless of whether the cells
  // underneath happen to be assigned/zoned or not. Purely a Round 1 sanity-check visual — Round 2 owns
  // the real selection UI polish (see the map-editor city-generation brief).
  _drawCellSelection(cells) {
    const selected = this.locations.selectedCellIndexes;
    if (!selected || selected.size === 0) return;
    const ctx = this.ctx;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3 / this.camera.zoom;
    ctx.setLineDash([6 / this.camera.zoom, 4 / this.camera.zoom]);
    for (const cellIndex of selected) {
      const cell = cells[cellIndex];
      if (!cell || cell.points.length < 3) continue;
      this._pathFor(cell.points);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // There is no map-wide rectangle anymore (see MapModel's own header) — a location's "bounds" are
  // just the bounding box of its own assigned Voronoi cells (see LocationsController.assignedCellPolygons).
  // Returns null with no active location (or one with no cells assigned yet), in which case
  // _drawMapBounds/_drawGrid simply draw nothing.
  _activeBounds() {
    const polygons = this.locations.assignedCellPolygons(this.map);
    if (polygons.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const points of polygons) {
      for (const p of points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    return { minX, minY, maxX, maxY };
  }

  _drawMapBounds() {
    const bounds = this._activeBounds();
    if (!bounds) return;
    const ctx = this.ctx;
    ctx.fillStyle = '#2a2a30';
    ctx.fillRect(bounds.minX, bounds.minY, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
    ctx.strokeStyle = '#555';
    ctx.lineWidth = 2 / this.camera.zoom;
    ctx.strokeRect(bounds.minX, bounds.minY, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  }

  _drawGrid() {
    const bounds = this._activeBounds();
    if (!bounds) return;
    const ctx = this.ctx;
    const step = 200;
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1 / this.camera.zoom;
    ctx.beginPath();
    for (let x = Math.floor(bounds.minX / step) * step; x <= bounds.maxX; x += step) {
      ctx.moveTo(x, bounds.minY);
      ctx.lineTo(x, bounds.maxY);
    }
    for (let y = Math.floor(bounds.minY / step) * step; y <= bounds.maxY; y += step) {
      ctx.moveTo(bounds.minX, y);
      ctx.lineTo(bounds.maxX, y);
    }
    ctx.stroke();
  }

  _drawZones() {
    const ctx = this.ctx;
    for (const zone of this.map.zones) {
      this._pathFor(zone.points);
      ctx.fillStyle = 'rgba(80,160,255,0.15)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(80,160,255,0.8)';
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.stroke();
      const c = this._centroid(zone.points);
      this._label(`${zone.name} [${zone.kind}]`, c.x, c.y, '#9fd0ff');
    }
  }

  _drawPoints() {
    const ctx = this.ctx;
    for (const point of this.map.points) {
      ctx.fillStyle = '#ffb347';
      ctx.beginPath();
      ctx.arc(point.x, point.y, 5 / this.camera.zoom, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 1.5 / this.camera.zoom;
      ctx.stroke();
      this._label(`${point.name} [${point.kind}]`, point.x, point.y - 12 / this.camera.zoom, '#ffb347');
    }
  }

  // Decor (billboard props, see model/decorRegistry.js): the foot marker is a diamond in the colour the prop is meant to have (its own, else the base colour of its type),
  // the footprint ring is the polygon the compile turns into a hole in the navmesh and/or a sight blocker: solid red = stops walking and shots, long amber dashes = stops
  // walking but shots pass, short teal dashes = walk through. Never filled like a wall: it is not drawn as one in game.
  _drawDecor() {
    const ctx = this.ctx;
    const types = this.decorTypes();
    const px = 1 / this.camera.zoom;
    for (const decor of this.map.decor ?? []) {
      const type = types?.get(decor.type);
      if (type) {
        const flags = effectiveDecorFlags(decor, type);
        this._pathFor(decorFootprintPolygon(decor, type.footprint));
        ctx.strokeStyle = flags.passable ? 'rgba(90,200,190,0.9)' : flags.shootThrough ? 'rgba(255,170,90,0.95)' : 'rgba(255,107,107,0.95)';
        ctx.lineWidth = (flags.passable ? 1.5 : 2) * px;
        ctx.setLineDash(flags.passable ? [5 * px, 4 * px] : flags.shootThrough ? [10 * px, 4 * px] : []);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const color = decor.color ?? type?.color ?? '#9aa0a6';
      const r = 6 * px;
      ctx.beginPath();
      ctx.moveTo(decor.x, decor.y - r);
      ctx.lineTo(decor.x + r, decor.y);
      ctx.lineTo(decor.x, decor.y + r);
      ctx.lineTo(decor.x - r, decor.y);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 1.5 * px;
      ctx.stroke();
      this._label(type ? type.label : `? ${decor.type}`, decor.x, decor.y - 12 * px, type ? '#cfe8c8' : '#ff9e9e');
    }
  }

  _drawObstacles(alpha = 1) {
    const ctx = this.ctx;
    ctx.globalAlpha = alpha;
    for (const rect of this.map.obstacleRects) {
      this._pathFor(rectToPolygon(rect));
      ctx.fillStyle = 'rgba(220,80,80,0.5)';
      ctx.fill();
      ctx.strokeStyle = '#ff6b6b';
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.stroke();
    }
    for (const poly of this.map.obstaclePolygons) {
      this._pathFor(poly.points);
      ctx.fillStyle = 'rgba(220,80,80,0.5)';
      ctx.fill();
      ctx.strokeStyle = '#ff6b6b';
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Wall cells filled like a plain obstacle (they become one on compile — see gridWallPolygons),
  // plus the grid's own outline and faint interior cell lines so empty (floor) cells stay visible
  // and clickable targets for the grid-wall paint tool, not just invisible negative space.
  _drawGrids(alpha = 1) {
    const ctx = this.ctx;
    ctx.globalAlpha = alpha;
    for (const grid of this.map.grids) {
      const { cols, rows } = gridDimensions(grid);

      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          if (!grid.walls[row * cols + col]) continue;
          this._pathFor(gridCellPolygon(grid, row, col));
          ctx.fillStyle = 'rgba(220,80,80,0.5)';
          ctx.fill();
          ctx.strokeStyle = '#ff6b6b';
          ctx.lineWidth = 1 / this.camera.zoom;
          ctx.stroke();
        }
      }

      ctx.strokeStyle = 'rgba(150,200,255,0.25)';
      ctx.lineWidth = 1 / this.camera.zoom;
      ctx.beginPath();
      for (let row = 0; row <= rows; row++) {
        const y = -grid.height / 2 + row * grid.cellSize;
        const a = gridLocalToWorld(grid, -grid.width / 2, y);
        const b = gridLocalToWorld(grid, grid.width / 2, y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      for (let col = 0; col <= cols; col++) {
        const x = -grid.width / 2 + col * grid.cellSize;
        const a = gridLocalToWorld(grid, x, -grid.height / 2);
        const b = gridLocalToWorld(grid, x, grid.height / 2);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      this._pathFor(rectToPolygon(grid));
      ctx.strokeStyle = 'rgba(150,200,255,0.9)';
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  _drawColorZones(alpha = 1) {
    const ctx = this.ctx;
    ctx.globalAlpha = alpha;
    for (const zone of groundPaintOrder(this.map.colorZones)) { // paint order: height, then order, then list position (a map without relief: the list order)
      this._pathFor(zone.points);
      ctx.fillStyle = zone.color;
      ctx.globalAlpha = alpha * 0.6; // fill translucent so overlapping zones and the grid stay legible
      ctx.fill();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = zone.color;
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // "Bake Obstacles" output (see navmesh/bakeObstacles.js / MapModel.bakedObstacles) — merged, colored
  // obstacle polygons, editable on the Visual tab exactly like colorZones (see ToolController._hitStack
  // and InspectorView's 'bakedObstacle' branch). Visual-tab-only (see render()) and always drawn at
  // full, solid color, on top of everything else on that tab — an author is actively selecting/
  // recoloring these here, unlike colorZones/obstacles which only need a dimmed spatial-reference
  // showing on the tab they're not being edited on.
  _drawBakedObstacles() {
    const ctx = this.ctx;
    for (const poly of this.map.bakedObstacles ?? []) {
      // Outer ring + hole rings as one path, filled evenodd — same pattern _drawNavMesh uses for its
      // own holes, so a courtyard fully enclosed by a ring of unioned obstacles (see bakeObstacles.js)
      // renders as an actual gap instead of being painted over as solid.
      ctx.beginPath();
      this._subPath(poly.points);
      for (const hole of poly.holes ?? []) this._subPath(hole);
      ctx.fillStyle = poly.color;
      ctx.fill('evenodd');
      ctx.strokeStyle = poly.color;
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.stroke();
    }
  }

  _drawNavMesh() {
    const ctx = this.ctx;
    for (const poly of this.map.navMesh.polygons ?? []) {
      // Outer ring + hole rings as one path, filled with the evenodd rule — punches the holes
      // (obstacles fully surrounded by this region's free space) out of the fill directly.
      ctx.beginPath();
      this._subPath(poly.points);
      for (const hole of poly.holes ?? []) this._subPath(hole);
      ctx.fillStyle = 'rgba(80,220,120,0.18)';
      ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(80,220,120,0.9)';
      ctx.lineWidth = 1.5 / this.camera.zoom;
      ctx.stroke();
    }
    this._drawNavMeshFaces();
  }

  // Purely a debug overlay — a real triangulation of the previewed region so its face density/shape is
  // visible (thin lines between faces), distinct from the actual server-side pathfinding mesh (see
  // triangulate.js's own header comment for why this doesn't need to match it exactly). Re-triangulating
  // is O(n²) in the merged ring's point count, so it's cached and only redone when `navMesh.polygons`
  // itself changes identity (a fresh Bake or map load) — not on every render (e.g. every mouse move).
  _drawNavMeshFaces() {
    const ctx = this.ctx;
    const polygons = this.map.navMesh.polygons ?? [];
    if (this._facesSource !== polygons) {
      this._facesSource = polygons;
      this._faces = polygons.flatMap((poly) => triangulatePolygon(poly));
    }

    ctx.strokeStyle = 'rgba(200,255,220,0.35)';
    ctx.lineWidth = 1 / this.camera.zoom;
    ctx.beginPath();
    for (const [a, b, c] of this._faces) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
    }
    ctx.stroke();
  }

  _subPath(points) {
    const ctx = this.ctx;
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
  }

  _drawDraft() {
    const draft = this.tools.draft;
    if (!draft) return;
    const ctx = this.ctx;
    ctx.strokeStyle = '#ffe066';
    ctx.lineWidth = 2 / this.camera.zoom;
    ctx.setLineDash([6 / this.camera.zoom, 4 / this.camera.zoom]);

    if (draft.type === 'rect' || draft.type === 'grid') {
      const { start, end } = draft;
      ctx.strokeRect(Math.min(start.x, end.x), Math.min(start.y, end.y), Math.abs(end.x - start.x), Math.abs(end.y - start.y));
    } else if (draft.type === 'polygon' || draft.type === 'zone' || draft.type === 'color-zone') {
      const pts = draft.cursor ? [...draft.points, draft.cursor] : draft.points;
      this._pathFor(pts, false);
      ctx.stroke();
      for (const p of draft.points) {
        ctx.fillStyle = '#ffe066';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3 / this.camera.zoom, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.setLineDash([]);
  }

  _drawSelection() {
    const id = this.tools.selectedId;
    if (!id) return;
    const shape = this.map.findById(id);
    if (!shape) return;
    const kind = this.map.kindOf(id);
    const ctx = this.ctx;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2 / this.camera.zoom;

    if (kind === 'rect' || kind === 'grid') {
      this._pathFor(rectToPolygon(shape));
      ctx.stroke();
      const rad = (shape.rotationDeg * Math.PI) / 180;
      // Must match ToolController._selectPointerDown's identical handle formula exactly, or the
      // rendered handle and the actual click target for grabbing it drift apart.
      const handle = { x: shape.centerX + Math.sin(rad) * 30, y: shape.centerY - Math.cos(rad) * 30 };
      ctx.beginPath();
      ctx.moveTo(shape.centerX, shape.centerY);
      ctx.lineTo(handle.x, handle.y);
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(handle.x, handle.y, 5 / this.camera.zoom, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'point' || kind === 'decor') {
      ctx.beginPath();
      ctx.arc(shape.x, shape.y, 8 / this.camera.zoom, 0, Math.PI * 2);
      ctx.stroke();
      const type = kind === 'decor' ? this.decorTypes()?.get(shape.type) : null;
      if (type) {
        this._pathFor(decorFootprintPolygon(shape, type.footprint));
        ctx.stroke();
      }
    } else {
      this._pathFor(shape.points);
      ctx.stroke();
      for (const p of shape.points) {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4 / this.camera.zoom, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  _pathFor(points, close = true) {
    const ctx = this.ctx;
    ctx.beginPath();
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    if (close) ctx.closePath();
  }

  _centroid(points) {
    const n = points.length;
    const x = points.reduce((s, p) => s + p.x, 0) / n;
    const y = points.reduce((s, p) => s + p.y, 0) / n;
    return { x, y };
  }

  _label(text, x, y, color) {
    const ctx = this.ctx;
    const size = 12 / this.camera.zoom;
    ctx.font = `${size}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText(text, x + 1 / this.camera.zoom, y + 1 / this.camera.zoom);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
}
