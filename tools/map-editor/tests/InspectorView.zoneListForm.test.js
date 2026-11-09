// @vitest-environment happy-dom
//
// This pass generalizes InspectorView's glade-only form (see InspectorView.gladeForm.test.js) into one
// shared _renderZoneListForm covering glade/farmland/pasture/plain (see the map-editor
// world-layout-options brief). Glade's own coverage stays in InspectorView.gladeForm.test.js unchanged
// (it still exercises the shared form, just through glade's own call sites/labels) — this file only
// covers what's NEW this pass: farmland/pasture's own labels + delete wording, and the owner-city picker
// that ONLY farmland/pasture get (never glade/plain).
import { describe, it, expect, vi } from 'vitest';
import { InspectorView } from '../src/view/InspectorView.js';
import { MapModel } from '../src/model/MapModel.js';
import { farmlandPendingId } from '../src/view/farmlandPendingId.js';
import { plainPendingId } from '../src/view/plainPendingId.js';

// Same "inject the collaborator" convention InspectorView.gladeForm.test.js's own fakeLc already uses —
// only what the zone-list form actually touches, plus `zones` (scanned by the owner picker for every
// city-typed cell).
function fakeLc({ zone, zones = {}, regenerateImpl = {} } = {}) {
  const calls = { farmland: [], pasture: [], plain: [] };
  const ownerCalls = [];
  return {
    calls,
    ownerCalls,
    worldLayout: {
      zones,
      zoneForCell: (i) => (i === 2 ? zone ?? null : zones[i] ?? null),
    },
    selectedCellIndexes: new Set(),
    setCellType: vi.fn(),
    setCellBiome: vi.fn(),
    setZoneOwner(map, cellIndex, ownerCellIndex) {
      ownerCalls.push({ cellIndex, ownerCellIndex });
    },
    regenerateFarmland(map, cellIndex, pois) {
      calls.farmland.push({ cellIndex, pois });
      const group = regenerateImpl.farmland ? regenerateImpl.farmland(map, cellIndex, pois) : { id: 'farmland-group-1', farmlandCellIndex: cellIndex, memberIds: [] };
      if (group) map.groups.push(group);
      return group;
    },
    regeneratePasture(map, cellIndex, pois) {
      calls.pasture = calls.pasture ?? [];
      calls.pasture.push({ cellIndex, pois });
      const group = { id: 'pasture-group-1', pastureCellIndex: cellIndex, memberIds: [] };
      map.groups.push(group);
      return group;
    },
    regeneratePlain(map, cellIndex, pois) {
      calls.plain.push({ cellIndex, pois });
      const group = { id: 'plain-group-1', plainCellIndex: cellIndex, memberIds: [] };
      map.groups.push(group);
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

describe('InspectorView zone-list form — farmland/pasture owner picker (this pass)', () => {
  it('a pending farmland cell shows the owner picker listing every city-typed cell, defaulting to none', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = farmlandPendingId(2);
    const zones = { 5: { type: 'city', city: { name: 'Дион' } }, 6: { type: 'city', city: {} } };
    const lc = fakeLc({ zone: { type: 'farmland', ownerCellIndex: null, pois: [] }, zones });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('h3').textContent).toContain('Ферма');
    const select = el.querySelector('select');
    expect(select).toBeTruthy();
    const optionTexts = [...select.querySelectorAll('option')].map((o) => o.textContent);
    expect(optionTexts).toContain('#5 — Дион');
    expect(optionTexts).toContain('#6');
    expect(select.value).toBe('');
  });

  it('the owner picker pre-fills from the zone record\'s current ownerCellIndex', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = farmlandPendingId(2);
    const zones = { 5: { type: 'city', city: { name: 'Дион' } } };
    const lc = fakeLc({ zone: { type: 'farmland', ownerCellIndex: 5, pois: [] }, zones });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('select').value).toBe('5');
  });

  it('changing the owner picker calls setZoneOwner directly, NOT the POI-list regenerate call', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = farmlandPendingId(2);
    const zones = { 5: { type: 'city', city: { name: 'Дион' } } };
    const lc = fakeLc({ zone: { type: 'farmland', ownerCellIndex: null, pois: [] }, zones });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const select = el.querySelector('select');
    select.value = '5';
    select.dispatchEvent(new Event('change'));

    expect(lc.ownerCalls).toEqual([{ cellIndex: 2, ownerCellIndex: 5 }]);
    expect(lc.calls.farmland).toHaveLength(0); // the owner edit never touched the POI-list regenerate path
  });

  it('selecting "none" clears ownerCellIndex back to null', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = farmlandPendingId(2);
    const zones = { 5: { type: 'city', city: { name: 'Дион' } } };
    const lc = fakeLc({ zone: { type: 'farmland', ownerCellIndex: 5, pois: [] }, zones });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const select = el.querySelector('select');
    select.value = '';
    select.dispatchEvent(new Event('change'));

    expect(lc.ownerCalls).toEqual([{ cellIndex: 2, ownerCellIndex: null }]);
  });

  it('committing the POI list on a farmland cell calls regenerateFarmland, not regenerateGlade', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = farmlandPendingId(2);
    const lc = fakeLc({ zone: { type: 'farmland', ownerCellIndex: null, pois: [] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === '+ POI').click();
    const row = el.querySelector('.inspector-poi-row');
    row.querySelector('.poi-type').value = 'Silo';
    el.querySelector('button.primary').click();

    // "+ POI" itself auto-commits too (same contract as the glade form — see
    // InspectorView.gladeForm.test.js's own equivalent test), so what matters is the FINAL call.
    expect(lc.calls.farmland.length).toBeGreaterThanOrEqual(1);
    expect(lc.calls.farmland[lc.calls.farmland.length - 1].cellIndex).toBe(2);
    expect(tools.selectedId).toBe('farmland-group-1');
  });
});

describe('InspectorView zone-list form — plain gets no owner picker at all', () => {
  it('a pending plain cell shows the POI list and no <select> at all', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = plainPendingId(2);
    const lc = fakeLc({ zone: { type: 'plain', pois: [] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('h3').textContent).toContain('Равнина');
    expect(el.querySelector('select')).toBeNull();
  });

  it('committing the POI list on a plain cell calls regeneratePlain', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = plainPendingId(2);
    const lc = fakeLc({ zone: { type: 'plain', pois: [] } });
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === '+ POI').click();
    el.querySelector('button.primary').click();

    expect(lc.calls.plain.length).toBeGreaterThanOrEqual(1);
    expect(tools.selectedId).toBe('plain-group-1');
  });
});
