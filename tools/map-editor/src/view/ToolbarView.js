// Binds the static toolbar DOM (index.html) to callbacks supplied by EditorController.
// Owns no state of its own beyond which tool/tab button is visually "active".
export class ToolbarView {
  constructor({ onToolChange, onViewChange, onSaveAll, onColorChange, onGridCellSizeChange, onRoadWidthChange, onMapFieldChange, onToggleBaked, onRerollVoronoi, onWorldCellSizeChange }) {
    this.toolButtons = [...document.querySelectorAll('.tool-btn')];
    this.toolButtons.forEach((btn) =>
      btn.addEventListener('click', () => {
        this.setActiveTool(btn.dataset.tool);
        // Road shares the Location tab's one color swatch with Color Zone (see index.html) — both read
        // the same #zone-color-input.
        if (btn.dataset.tool === 'color-zone' || btn.dataset.tool === 'road') onColorChange(document.getElementById('zone-color-input').value);
        // Only matters for a NEW grid's placement (cellSize is baked into the grid once placed,
        // see MapModel.addGrid) — re-read every time this tool is (re-)selected, not just once at
        // startup, so changing the input between placements takes effect for the next one. Road's
        // own width input works the same way.
        if (btn.dataset.tool === 'grid') onGridCellSizeChange(Number(document.getElementById('grid-cell-size').value) || 50);
        if (btn.dataset.tool === 'road') onRoadWidthChange(Number(document.getElementById('road-width-input').value) || 40);
        onToolChange(btn.dataset.tool);
      })
    );

    this.tabButtons = [...document.querySelectorAll('.tab-btn')];
    this.tabButtons.forEach((btn) =>
      btn.addEventListener('click', () => {
        this.setActiveView(btn.dataset.view);
        this.setActiveTool('select');
        onViewChange(btn.dataset.view);
      })
    );

    document.getElementById('zone-color-input').addEventListener('input', (e) => onColorChange(e.target.value));
    document.getElementById('grid-cell-size').addEventListener('change', (e) => onGridCellSizeChange(Number(e.target.value) || 50));
    document.getElementById('road-width-input').addEventListener('change', (e) => onRoadWidthChange(Number(e.target.value) || 40));

    // One button for the editor's one map, one destination (see EditorController._onSaveAll's own
    // comment) — replaces what used to be four separate buttons (Bake All / Save / Compile / Compile
    // Client) plus a Load file picker the editor no longer needs, since it always opens the same
    // hardcoded map (see EditorController's DEFAULT_MAP_ID).
    document.getElementById('btn-save-all').addEventListener('click', () => {
      const padding = Number(document.getElementById('padding').value) || 0;
      onSaveAll(padding);
    });

    document.getElementById('toggle-baked').addEventListener('change', (e) => onToggleBaked(e.target.checked));

    document.getElementById('btn-reroll-voronoi').addEventListener('click', onRerollVoronoi);
    document.getElementById('world-cell-size').addEventListener('change', (e) => onWorldCellSizeChange(Number(e.target.value) || 1));

    document.getElementById('map-name').addEventListener('change', () => onMapFieldChange(this.readMapFields()));
  }

  setActiveTool(tool) {
    this.toolButtons.forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  }

  setActiveView(view) {
    this.tabButtons.forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    document.getElementById('view-gameplay').classList.toggle('hidden', view !== 'gameplay');
    document.getElementById('view-locations').classList.toggle('hidden', view !== 'locations');
  }

  readMapFields() {
    return {
      name: document.getElementById('map-name').value,
    };
  }

  setMapFields(map) {
    document.getElementById('map-name').value = map.name;
    document.getElementById('padding').value = map.navMeshPadding;
  }

  setWorldCellSize(cellSize) {
    document.getElementById('world-cell-size').value = cellSize;
  }

  // The Location tab is gated by the active World-tab location (see Part 4 of the map-editor
  // city-generation brief) — disables the tab button entirely with no active location (existing
  // button:disabled CSS already present).
  setLocationGating(hasActiveLocation) {
    document.getElementById('tab-gameplay').disabled = !hasActiveLocation;
  }
}
