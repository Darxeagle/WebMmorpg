// Locations tab's tree nodes (see TreeView) — the free-form location list (see WorldLayoutModel) an
// author builds up, re-expressed through the shared tree component instead of the old
// LocationsPanelView's own bespoke rendering (Round 2 of the map-editor city-generation brief, point 2).
// Cell type/biome property editing moved to InspectorView (see its _renderLocationsSelection — the
// existing multi-cell click-to-select selection, Round 1, is this tab's equivalent of "what's currently
// selected for editing," the same role tools.selectedId plays for the Location tab, so it renders where
// every other tab's selection-editing UI already lives) — this adapter is purely the location list +
// the "spin the current cell selection off into a new location" creation affordance, both of which the
// old LocationsPanelView also rendered in the left panel.
//
// The hint text + selection summary + create-location input/button are NOT expressible as ordinary
// generic rows (an input+button pair, not a label+swatch+actions row) — rendered via TreeView's `custom`
// escape hatch instead, the one place this file's own DOM-building knowledge belongs.
export class LocationsTreeAdapter {
  constructor(map, locationsController) {
    this.map = map;
    this.lc = locationsController;
  }

  buildNodes() {
    const nodes = [this._selectionNode()];
    const { worldLayout, activeLocationId } = this.lc;
    if (worldLayout.locations.length === 0) {
      nodes.push({ id: 'empty', custom: (el) => { el.className = 'empty'; el.textContent = 'Нет локаций'; } });
      return nodes;
    }
    for (const location of worldLayout.locations) nodes.push(this._locationRow(location, location.id === activeLocationId));
    return nodes;
  }

  _selectionNode() {
    return {
      id: 'selection',
      custom: (container) => {
        const hint = document.createElement('div');
        hint.className = 'locations-hint';
        hint.textContent = 'Кликните ячейку на поле, чтобы выбрать её. Shift/Ctrl+клик добавляет или убирает ячейку из выбора.';
        container.appendChild(hint);

        const indexes = [...this.lc.selectedCellIndexes].sort((a, b) => a - b);
        const label = document.createElement('div');
        label.className = 'locations-selection-label';
        label.textContent = indexes.length === 0 ? 'Ничего не выбрано' : `Выбрано ячеек: ${indexes.length} (#${indexes.join(', #')})`;
        container.appendChild(label);

        const row = document.createElement('div');
        row.className = 'locations-add-row';
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'Название новой локации';
        input.disabled = indexes.length === 0;
        const createBtn = document.createElement('button');
        createBtn.textContent = '+';
        createBtn.title = 'Создать локацию из выбранных ячеек';
        createBtn.disabled = indexes.length === 0;
        const commit = () => {
          if (!input.value.trim()) return;
          this.lc.createLocationFromSelection(this.map, input.value);
        };
        createBtn.addEventListener('click', commit);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') commit();
        });
        row.appendChild(input);
        row.appendChild(createBtn);
        container.appendChild(row);

        const divider = document.createElement('div');
        divider.className = 'locations-hint';
        divider.textContent = 'Локации:';
        container.appendChild(divider);
      },
    };
  }

  _locationRow(location, active) {
    return {
      id: location.id,
      label: location.name,
      title: 'Клик — сделать активной для вкладки Location',
      selected: active,
      swatch: this.lc.colorForLocation(location.id),
      onClick: () => this.lc.setActiveLocation(location.id),
      actions: [
        { icon: '✎', title: 'Переименовать', onClick: () => this.lc.renameLocation(location.id) },
        { icon: '✕', title: 'Удалить', onClick: () => this.lc.removeLocation(location.id) },
      ],
    };
  }
}
