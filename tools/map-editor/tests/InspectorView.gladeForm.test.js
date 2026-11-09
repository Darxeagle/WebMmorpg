// @vitest-environment happy-dom
//
// InspectorView's glade-params form (Round 3's Points-of-Interest round) — since generalized, along
// with farmland/pasture/plain, into the shared _renderZoneListForm (see InspectorView.
// zoneListForm.test.js for what's NEW to that generalization: farmland/pasture's own labels and the
// owner-city picker). This file keeps exercising that shared form through glade's own call sites/labels,
// unchanged. Mirrors InspectorView.cityForm.test.js's own coverage shape (pending vs. already-generated,
// commit reads every staged field, delete-button confirm flow) for the structurally similar "list of
// things + regenerate" pattern, plus the add/remove POI row behavior City's own form doesn't need.
import { describe, it, expect, vi } from 'vitest';
import { InspectorView } from '../src/view/InspectorView.js';
import { MapModel } from '../src/model/MapModel.js';
import { gladePendingId } from '../src/view/gladePendingId.js';

// A fake LocationsController double — only what InspectorView's glade form actually touches
// (worldLayout.zoneForCell for the current POI list, regenerateGlade) — same "inject the collaborator"
// convention InspectorView.cityForm.test.js's own fakeLc already uses.
function fakeLc({ zone, regenerateGladeImpl } = {}) {
  const calls = [];
  return {
    calls,
    worldLayout: { zoneForCell: () => zone ?? null },
    selectedCellIndexes: new Set(),
    setCellType: vi.fn(),
    setCellBiome: vi.fn(),
    regenerateGlade(map, cellIndex, pois) {
      calls.push({ cellIndex, pois });
      const group = regenerateGladeImpl
        ? regenerateGladeImpl(map, cellIndex, pois)
        : { id: 'glade-group-1', gladeCellIndex: cellIndex, memberIds: [] };
      if (group) map.groups.push(group);
      return group;
    },
  };
}

function fakeTools() {
  return {
    view: 'gameplay',
    selectedId: null,
    selectShape(id) {
      this.selectedId = id;
    },
    deleteGroup: vi.fn(),
  };
}

describe('InspectorView glade-params form', () => {
  it('a pending (not-yet-generated) glade cell shows an empty POI list and a Generate button', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = gladePendingId(2);
    const lc = fakeLc({ zone: { type: 'glade', pois: [] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('h3').textContent).toContain('не сгенерирована');
    expect(el.querySelectorAll('.inspector-poi-row')).toHaveLength(0);
    expect(el.querySelector('button.primary').textContent).toBe('Сгенерировать');
  });

  it('a pending cell with an existing POI list (type set but not yet generated) pre-fills one row per POI', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = gladePendingId(2);
    const pois = [
      { id: 'p1', x: 10, y: 20, size: 0, poiType: 'Shrine' },
      { id: 'p2', x: 30, y: 40, size: 40, poiType: 'BanditCamp', template: 'forest_bandit_camp' },
    ];
    const lc = fakeLc({ zone: { type: 'glade', pois } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    const rows = el.querySelectorAll('.inspector-poi-row');
    expect(rows).toHaveLength(2);
    expect(rows[1].querySelector('.poi-template').value).toBe('forest_bandit_camp');
  });

  it('the "+ POI" button adds a new blank row without re-rendering (no full-panel reset)', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = gladePendingId(2);
    const lc = fakeLc({ zone: { type: 'glade', pois: [] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === '+ POI').click();
    expect(el.querySelectorAll('.inspector-poi-row')).toHaveLength(1);

    [...el.querySelectorAll('button')].find((b) => b.textContent === '+ POI').click();
    expect(el.querySelectorAll('.inspector-poi-row')).toHaveLength(2);
  });

  it('a row\'s own remove button (✕) deletes just that row', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = gladePendingId(2);
    const pois = [
      { id: 'p1', x: 0, y: 0, size: 0, poiType: 'A' },
      { id: 'p2', x: 0, y: 0, size: 0, poiType: 'B' },
    ];
    const lc = fakeLc({ zone: { type: 'glade', pois } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    el.querySelectorAll('.inspector-poi-row')[0].querySelector('.poi-remove').click();

    const rows = el.querySelectorAll('.inspector-poi-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('.poi-type').value).toBe('B');
  });

  it('clicking Generate reads every row into a pois list and calls regenerateGlade with it, then selects the new group', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = gladePendingId(2);
    const lc = fakeLc({ zone: { type: 'glade', pois: [] } });
    const onChange = vi.fn();
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, onChange);
    view.render();

    // "+ POI" itself auto-commits too (see this file's header / InspectorView's own auto-commit-on-any-
    // change contract) — with an empty row, that first call carries an empty-ish POI record. What
    // matters is the FINAL commit, once every field on the row has actually been edited.
    [...el.querySelectorAll('button')].find((b) => b.textContent === '+ POI').click();
    const row = el.querySelector('.inspector-poi-row');
    row.querySelector('.poi-type').value = 'BanditCamp';
    row.querySelector('.poi-template').value = 'forest_bandit_camp_v2';
    row.querySelector('.poi-x').value = '150';
    row.querySelector('.poi-y').value = '250';
    row.querySelector('.poi-size').value = '40';

    el.querySelector('button.primary').click();

    expect(lc.calls.length).toBeGreaterThanOrEqual(1);
    const { cellIndex, pois } = lc.calls[lc.calls.length - 1];
    expect(cellIndex).toBe(2);
    expect(pois).toHaveLength(1);
    expect(pois[0]).toMatchObject({ poiType: 'BanditCamp', template: 'forest_bandit_camp_v2', x: 150, y: 250, size: 40 });
    expect(tools.selectedId).toBe('glade-group-1');
    expect(onChange).toHaveBeenCalled();
  });

  it('an empty template is omitted from the committed POI record, not persisted as a blank string', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = gladePendingId(2);
    const lc = fakeLc({ zone: { type: 'glade', pois: [] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === '+ POI').click();
    el.querySelector('.poi-type').value = 'Shrine';
    el.querySelector('button.primary').click();

    expect(lc.calls[0].pois[0]).not.toHaveProperty('template');
  });

  it('a blank poiType defaults to PointOfInterest', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = gladePendingId(2);
    const lc = fakeLc({ zone: { type: 'glade', pois: [] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === '+ POI').click();
    el.querySelector('button.primary').click();

    expect(lc.calls[0].pois[0].poiType).toBe('PointOfInterest');
  });

  it('an already-generated glade labels the button Regenerate and shows the delete button', () => {
    const map = new MapModel();
    const group = map.addGroup('Glade', []);
    group.gladeCellIndex = 2;
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc({ zone: { type: 'glade', pois: [{ id: 'p1', x: 0, y: 0, size: 0, poiType: 'A' }] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('h3').textContent).not.toContain('не сгенерирована');
    expect(el.querySelector('button.primary').textContent).toBe('Регенерировать');
    expect([...el.querySelectorAll('button')].some((b) => b.textContent === 'Удалить поляну')).toBe(true);
  });

  it('the glade form\'s delete button confirms via the injected confirmFn with a glade-specific message before calling tools.deleteGroup', () => {
    const map = new MapModel();
    const group = map.addGroup('Поляна', ['a']);
    group.gladeCellIndex = 2;
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc({ zone: { type: 'glade', pois: [] } });
    const el = document.createElement('div');
    const confirmFn = vi.fn(() => true);
    const view = new InspectorView(el, map, tools, lc, () => {}, { confirmFn });
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === 'Удалить поляну').click();

    expect(confirmFn).toHaveBeenCalledWith(expect.stringContaining('поляну'));
    expect(tools.deleteGroup).toHaveBeenCalledWith(group.id);
  });

  it('the glade form\'s delete button does nothing when the injected confirmFn declines', () => {
    const map = new MapModel();
    const group = map.addGroup('Поляна', []);
    group.gladeCellIndex = 2;
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc({ zone: { type: 'glade', pois: [] } });
    const el = document.createElement('div');
    const confirmFn = vi.fn(() => false);
    const view = new InspectorView(el, map, tools, lc, () => {}, { confirmFn });
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === 'Удалить поляну').click();

    expect(tools.deleteGroup).not.toHaveBeenCalled();
  });

  it('a group id that is NOT a glade group (no gladeCellIndex) falls through to the ordinary "nothing selected" state', () => {
    const map = new MapModel();
    const group = map.addGroup('Plain group', []);
    const tools = fakeTools();
    tools.selectedId = group.id;
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, fakeLc(), () => {});

    view.render();

    expect(el.querySelector('.empty')).toBeTruthy();
  });
});
