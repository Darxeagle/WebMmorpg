// @vitest-environment happy-dom
//
// Locations tab's tree adapter — the location list + "create from selection" affordance, re-expressed
// through the shared TreeView (see LocationsTreeAdapter.js's own header comment). The custom
// hint/selection/create row needs a real DOM to render into (TreeView's `custom` escape hatch), so this
// file runs under happy-dom; the location-row logic itself doesn't.
import { describe, it, expect } from 'vitest';
import { LocationsTreeAdapter } from '../src/view/LocationsTreeAdapter.js';

// Placeholder MapModel — this adapter only ever forwards it verbatim to
// LocationsController.createLocationFromSelection (which needs a real one to regenerate the newly
// assigned cells' territory tint), so identity is all these tests need to check.
const MAP = {};

function fakeLc({ locations = [], activeLocationId = null, selectedCellIndexes = new Set() } = {}) {
  const calls = { setActiveLocation: [], renameLocation: [], removeLocation: [], createLocationFromSelection: [] };
  return {
    calls,
    worldLayout: { locations },
    activeLocationId,
    selectedCellIndexes,
    colorForLocation: () => '#123456',
    setActiveLocation(id) {
      calls.setActiveLocation.push(id);
    },
    renameLocation(id) {
      calls.renameLocation.push(id);
    },
    removeLocation(id) {
      calls.removeLocation.push(id);
    },
    createLocationFromSelection(map, name) {
      calls.createLocationFromSelection.push({ map, name });
    },
  };
}

describe('LocationsTreeAdapter — location list rows', () => {
  it('with no locations, shows the selection node plus an empty-list indicator', () => {
    const adapter = new LocationsTreeAdapter(MAP, fakeLc());
    const nodes = adapter.buildNodes();
    expect(nodes).toHaveLength(2);
    expect(nodes[0].id).toBe('selection');
    expect(nodes[1].id).toBe('empty');
  });

  it('one row per location, marking the active one selected', () => {
    const locations = [{ id: 'a', name: 'Дион' }, { id: 'b', name: 'Пирей' }];
    const adapter = new LocationsTreeAdapter(MAP, fakeLc({ locations, activeLocationId: 'b' }));
    const nodes = adapter.buildNodes().slice(1); // drop the selection node
    expect(nodes.map((n) => ({ id: n.id, label: n.label, selected: n.selected }))).toEqual([
      { id: 'a', label: 'Дион', selected: false },
      { id: 'b', label: 'Пирей', selected: true },
    ]);
  });

  it('clicking a row calls setActiveLocation with that location\'s id', () => {
    const locations = [{ id: 'a', name: 'Дион' }];
    const lc = fakeLc({ locations });
    const adapter = new LocationsTreeAdapter(MAP, lc);
    const [, row] = adapter.buildNodes();
    row.onClick();
    expect(lc.calls.setActiveLocation).toEqual(['a']);
  });

  it('the rename/remove actions call renameLocation/removeLocation with that location\'s id', () => {
    const locations = [{ id: 'a', name: 'Дион' }];
    const lc = fakeLc({ locations });
    const adapter = new LocationsTreeAdapter(MAP, lc);
    const [, row] = adapter.buildNodes();
    const [renameAction, removeAction] = row.actions;
    renameAction.onClick();
    removeAction.onClick();
    expect(lc.calls.renameLocation).toEqual(['a']);
    expect(lc.calls.removeLocation).toEqual(['a']);
  });
});

describe('LocationsTreeAdapter — selection/create-from-selection custom row', () => {
  it('disables the create input/button when nothing is selected', () => {
    const adapter = new LocationsTreeAdapter(MAP, fakeLc({ selectedCellIndexes: new Set() }));
    const [selectionNode] = adapter.buildNodes();
    const el = document.createElement('div');
    selectionNode.custom(el);
    expect(el.querySelector('input').disabled).toBe(true);
    expect(el.querySelector('button').disabled).toBe(true);
    expect(el.textContent).toContain('Ничего не выбрано');
  });

  it('enables the create input/button and shows the selected cell count once cells are selected', () => {
    const lc = fakeLc({ selectedCellIndexes: new Set([2, 5]) });
    const adapter = new LocationsTreeAdapter(MAP, lc);
    const [selectionNode] = adapter.buildNodes();
    const el = document.createElement('div');
    selectionNode.custom(el);

    expect(el.querySelector('input').disabled).toBe(false);
    expect(el.querySelector('button').disabled).toBe(false);
    expect(el.textContent).toContain('Выбрано ячеек: 2');
  });

  it('clicking the create button with a name calls createLocationFromSelection', () => {
    const lc = fakeLc({ selectedCellIndexes: new Set([2]) });
    const adapter = new LocationsTreeAdapter(MAP, lc);
    const [selectionNode] = adapter.buildNodes();
    const el = document.createElement('div');
    selectionNode.custom(el);

    el.querySelector('input').value = 'Дион';
    el.querySelector('button').click();
    expect(lc.calls.createLocationFromSelection).toEqual([{ map: MAP, name: 'Дион' }]);
  });

  it('a blank name never calls createLocationFromSelection', () => {
    const lc = fakeLc({ selectedCellIndexes: new Set([2]) });
    const adapter = new LocationsTreeAdapter(MAP, lc);
    const [selectionNode] = adapter.buildNodes();
    const el = document.createElement('div');
    selectionNode.custom(el);

    el.querySelector('input').value = '   ';
    el.querySelector('button').click();
    expect(lc.calls.createLocationFromSelection).toEqual([]);
  });
});
