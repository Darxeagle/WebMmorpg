// @vitest-environment happy-dom
//
// InspectorView's city-params form (see its own _renderCityForm) — the Round 2 replacement for the
// retired #city-modal. Focused on the flow the round's brief specifically calls out: editing the form
// and committing calls LocationsController.regenerateCity with the right params, for both a
// not-yet-generated ("pending") city cell and an already-generated one being re-edited. Also covers the
// Locations tab's cell multi-selection bulk Type/Biome editor (point 2 of the round's brief), which
// lives in this same view.
import { describe, it, expect, vi } from 'vitest';
import { InspectorView } from '../src/view/InspectorView.js';
import { MapModel } from '../src/model/MapModel.js';
import { cityPendingId } from '../src/view/cityPendingId.js';
import {
  DEFAULT_WALL_THICKNESS,
  DEFAULT_WALL_COLOR,
  DEFAULT_GATE_WIDTH,
  DEFAULT_HOUSE_COUNT,
  DEFAULT_HOUSE_SIZE,
  DEFAULT_HOUSE_DISTANCE,
  DEFAULT_PLAZA_COLOR,
  DEFAULT_PLAZA_PAVEMENT_COLOR,
  DEFAULT_OUTSKIRTS_COLOR,
  HOUSE_SPOT_CELL_SIZE,
  houseTransformAt,
} from '../src/locations/cityGenerator.js';

// A fake LocationsController double — only what InspectorView's city form / locations-selection branch
// actually touches (getField for the cell's own vertex count/site, regenerateCity, worldLayout.
// zoneForCell, selectedCellIndexes/setCellType/setCellBiome for the bulk editor) — same "inject the
// collaborator" convention LocationsController.test.js's own fakeMap/fakeIo already use. `site` is
// (5,5) — the centroid of the default square — so each vertex sits exactly sqrt(50)≈7.07 from it,
// giving a round default per-vertex wall distance (see the "pre-filled from defaults" test below).
function fakeLc({ cellPoints, regenerateCityImpl } = {}) {
  const points = cellPoints ?? [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  const cells = [];
  cells[2] = { site: { x: 5, y: 5 }, points };
  const calls = [];
  return {
    calls,
    getField: () => ({ cells }),
    worldLayout: { zoneForCell: () => null },
    selectedCellIndexes: new Set(),
    setCellType: vi.fn(),
    setCellBiome: vi.fn(),
    regenerateCity(map, cellIndex, params) {
      calls.push({ cellIndex, params });
      const group = regenerateCityImpl
        ? regenerateCityImpl(map, cellIndex, params)
        : { id: 'group-1', cityCellIndex: cellIndex, cityParams: params, memberIds: [] };
      if (group) map.groups.push(group);
      return group;
    },
  };
}

function fakeTools(view = 'gameplay') {
  return {
    view,
    selectedId: null,
    selectShape(id) {
      this.selectedId = id;
    },
    deleteGroup: vi.fn(),
  };
}

describe('InspectorView city-params form', () => {
  it('a pending (not-yet-generated) city cell shows the form pre-filled from cityGenerator defaults', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = cityPendingId(2);
    const lc = fakeLc();
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('h3').textContent).toContain('не сгенерирован');
    // One per-vertex wall-distance input, pre-filled from DEFAULT_WALL_INSET's fraction of that
    // vertex's own site-to-vertex length — 4 for this fixture's cell (site (5,5), vertices sqrt(50)
    // away, see fakeLc's own header). Shares the same `.inspector-gates-list` container class as the
    // gate checkboxes below, so it's selected by input type, not by any max='1' attribute (the old
    // single-`t` field this replaced no longer exists at all).
    const distInputs = [...el.querySelectorAll('.inspector-gates-list input[type=number]')];
    expect(distInputs).toHaveLength(4); // one per cell vertex
    for (const input of distInputs) expect(Number(input.value)).toBe(4);
    expect(el.querySelectorAll('.inspector-gates-list input[type=checkbox]')).toHaveLength(4); // gate checkboxes, one per cell vertex
    expect(el.querySelector('button.primary').textContent).toBe('Сгенерировать');
  });

  it('clicking Generate reads every field and calls regenerateCity once, then selects the new group', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = cityPendingId(2);
    const lc = fakeLc();
    const onChange = vi.fn();
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, onChange);
    view.render();

    el.querySelector('input[type=text]').value = 'Дион';
    el.querySelector('button.primary').click();

    expect(lc.calls).toHaveLength(1);
    const { cellIndex, params } = lc.calls[0];
    expect(cellIndex).toBe(2);
    expect(params.name).toBe('Дион');
    expect(params.wallDistances).toEqual([4, 4, 4, 4]); // unedited — each vertex's own default inset (see fakeLc's header)
    expect(params.wallThickness).toBe(DEFAULT_WALL_THICKNESS);
    expect(params.gateWidth).toBe(DEFAULT_GATE_WIDTH);
    expect(params.gateEdges).toEqual([]);
    expect(params.houseCount).toBe(DEFAULT_HOUSE_COUNT);
    expect(params.houseDistance).toBe(DEFAULT_HOUSE_DISTANCE);
    expect(params.houseSize).toBe(DEFAULT_HOUSE_SIZE);
    expect(params.plazaColor).toBe(DEFAULT_PLAZA_COLOR);
    // Round 3 fields — same defaults cityGenerator.js itself falls back to.
    expect(params.wallColor).toBe(DEFAULT_WALL_COLOR);
    expect(params.towers).toBe(false);
    expect(params.plazaPavementColor).toBe(DEFAULT_PLAZA_PAVEMENT_COLOR);
    expect(params.outskirtsColor).toBe(DEFAULT_OUTSKIRTS_COLOR);

    expect(tools.selectedId).toBe('group-1');
    expect(onChange).toHaveBeenCalled();
  });

  it('Round 3: checking the towers checkbox and editing wallColor/plazaPavementColor sends them through to regenerateCity', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = cityPendingId(2);
    const lc = fakeLc();
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const towersCheckbox = [...el.querySelectorAll('input[type=checkbox]')].find((cb) => !cb.closest('.inspector-gates-list'));
    towersCheckbox.checked = true;
    const colorInputs = [...el.querySelectorAll('input[type=color]')];
    // Form order: wallColor, plazaColor, plazaPavementColor, outskirtsColor (house color dropped — see
    // the house-generation redesign).
    const [wallColorInput, , plazaPavementColorInput] = colorInputs;
    wallColorInput.value = '#123123';
    plazaPavementColorInput.value = '#abcabc';

    el.querySelector('button.primary').click();

    expect(lc.calls[0].params.towers).toBe(true);
    expect(lc.calls[0].params.wallColor).toBe('#123123');
    expect(lc.calls[0].params.plazaPavementColor).toBe('#abcabc');
  });

  it('checked gate boxes are collected as gateEdges in vertex-index order', () => {
    const map = new MapModel();
    const tools = fakeTools();
    tools.selectedId = cityPendingId(2);
    const lc = fakeLc();
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const checkboxes = [...el.querySelectorAll('.inspector-gates-list input[type=checkbox]')];
    checkboxes[0].checked = true;
    checkboxes[2].checked = true;
    el.querySelector('button.primary').click();

    expect(lc.calls[0].params.gateEdges).toEqual([0, 2]);
  });

  it('an already-generated city pre-fills the form from the WorldLayoutModel sidecar (not group.cityParams), and labels the button Regenerate', () => {
    const map = new MapModel();
    const group = map.addGroup('Дион', []);
    group.cityCellIndex = 2;
    const cityOptions = {
      name: 'Дион',
      t: 0.75,
      wallThickness: 40,
      gateEdges: [1],
      houseSize: 200,
      houseDistance: 500,
      plazaColor: '#abcdef',
    };
    group.cityParams = cityOptions; // denormalized display-only copy — see cityGenerator.js's own header
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc();
    lc.worldLayout.zoneForCell = (i) => (i === 2 ? { type: 'city', city: cityOptions } : null);
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('h3').textContent).not.toContain('не сгенерирован');
    expect(el.querySelector('input[type=text]').value).toBe('Дион');
    const checkboxes = [...el.querySelectorAll('.inspector-gates-list input[type=checkbox]')];
    expect(checkboxes.map((cb) => cb.checked)).toEqual([false, true, false, false]);
    expect(el.querySelector('button.primary').textContent).toBe('Регенерировать');
  });

  it('Round 3: an already-generated city pre-fills wallColor/towers/plazaPavementColor from the sidecar', () => {
    const map = new MapModel();
    const group = map.addGroup('Дион', []);
    group.cityCellIndex = 2;
    const cityOptions = {
      name: 'Дион',
      t: 0.5,
      wallThickness: 20,
      wallColor: '#445566',
      towers: true,
      plazaColor: '#abcdef',
      plazaPavementColor: '#112233',
    };
    group.cityParams = cityOptions;
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc();
    lc.worldLayout.zoneForCell = (i) => (i === 2 ? { type: 'city', city: cityOptions } : null);
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    const colorInputs = [...el.querySelectorAll('input[type=color]')];
    expect(colorInputs[0].value).toBe('#445566'); // wallColor
    expect(colorInputs[2].value).toBe('#112233'); // plazaPavementColor (house-color input dropped, so this shifts from index 3 to 2)
    const towersCheckbox = [...el.querySelectorAll('input[type=checkbox]')].find((cb) => !cb.closest('.inspector-gates-list'));
    expect(towersCheckbox.checked).toBe(true);
  });

  it('editing a field before clicking Regenerate sends the EDITED value, not the pre-filled one', () => {
    const map = new MapModel();
    const group = map.addGroup('Дион', []);
    group.cityCellIndex = 2;
    const cityOptions = { name: 'Дион', t: 0.5, wallThickness: 20 };
    group.cityParams = cityOptions;
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc();
    lc.worldLayout.zoneForCell = (i) => (i === 2 ? { type: 'city', city: cityOptions } : null);
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const thicknessInput = [...el.querySelectorAll('input[type=number]')].find((i) => Number(i.value) === 20);
    thicknessInput.value = '99';
    el.querySelector('button.primary').click();

    expect(lc.calls[0].params.wallThickness).toBe(99);
  });

  it('the city form\'s delete button confirms via the injected confirmFn (not the bare global) before calling tools.deleteGroup', () => {
    const map = new MapModel();
    const group = map.addGroup('Дион', ['a', 'b']);
    group.cityCellIndex = 2;
    group.cityParams = { name: 'Дион', t: 0.5, wallThickness: 20 };
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc();
    const el = document.createElement('div');
    const confirmFn = vi.fn(() => true);
    const view = new InspectorView(el, map, tools, lc, () => {}, { confirmFn });
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === 'Удалить город').click();

    expect(confirmFn).toHaveBeenCalledWith(expect.stringContaining('Дион'));
    expect(tools.deleteGroup).toHaveBeenCalledWith(group.id);
  });

  it('the city form\'s delete button does nothing when the injected confirmFn declines', () => {
    const map = new MapModel();
    const group = map.addGroup('Дион', []);
    group.cityCellIndex = 2;
    group.cityParams = { name: 'Дион', t: 0.5, wallThickness: 20 };
    const tools = fakeTools();
    tools.selectedId = group.id;
    const lc = fakeLc();
    const el = document.createElement('div');
    const confirmFn = vi.fn(() => false);
    const view = new InspectorView(el, map, tools, lc, () => {}, { confirmFn });
    view.render();

    [...el.querySelectorAll('button')].find((b) => b.textContent === 'Удалить город').click();

    expect(tools.deleteGroup).not.toHaveBeenCalled();
  });

  it('a group id that is NOT a city group (no cityCellIndex) falls through to the ordinary "nothing selected" state', () => {
    const map = new MapModel();
    const group = map.addGroup('Plain group', []); // no cityCellIndex — not every MapModel group is a city
    const tools = fakeTools();
    tools.selectedId = group.id;
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, fakeLc(), () => {});

    view.render();

    expect(el.querySelector('.empty')).toBeTruthy();
  });
});

// A house spot (a grid stamped with `houseIndex`, see cityGenerator.js's own header) gets its own narrow
// Inspector form instead of the ordinary grid fields — LIVE edits (writes straight onto the shape),
// never regenerateCity/a full city regen (see InspectorView._renderHouseSpotForm's own header).
describe('InspectorView house-spot form', () => {
  function setupHouseSpot({ site = { x: 100, y: 100 }, houseCount = 4, houseDistance = 100 } = {}) {
    const map = new MapModel();
    const cellIndex = 2;
    const group = map.addGroup('Дион', []);
    group.cityCellIndex = cellIndex;
    group.cityParams = { houseCount, houseDistance };
    const { x, y, rotationDeg } = houseTransformAt(site, 0, houseCount, houseDistance, 0, 0, 0);
    const grid = map.addGrid({ centerX: x, centerY: y, width: 50, height: 50 }, HOUSE_SPOT_CELL_SIZE);
    grid.rotationDeg = rotationDeg;
    grid.houseIndex = 0;
    grid.size = 50;
    grid.distanceOffset = 0;
    grid.angleOffsetDeg = 0;
    grid.rotationOffsetDeg = 0;
    map.setGroupMembers(group.id, [grid.id]); // stamps grid.groupId, needed by the form's offset math

    // applyOffsets (see InspectorView._renderHouseSpotForm) reads houseCount/houseDistance from the
    // WorldLayoutModel sidecar now, not group.cityParams (which stays only a denormalized display copy
    // — see cityGenerator.js's own header) — so the fake `lc` needs its own worldLayout.zoneForCell too.
    const lc = {
      getField: () => ({ cells: { [cellIndex]: { site } } }),
      worldLayout: { zoneForCell: (i) => (i === cellIndex ? { type: 'city', city: { houseCount, houseDistance } } : null) },
    };
    return { map, group, grid, lc, cellIndex, site, houseCount, houseDistance };
  }

  it('a selected house-spot grid renders the narrow per-spot form (Size + 3 offsets), not the ordinary grid fields', () => {
    const { map, grid, lc } = setupHouseSpot();
    const tools = fakeTools();
    tools.selectedId = grid.id;
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    const labels = [...el.querySelectorAll('label')].map((l) => l.textContent);
    expect(labels).toContain('Size');
    expect(labels.some((l) => l.includes('Дистанция'))).toBe(true);
    expect(labels.some((l) => l.includes('Угол'))).toBe(true);
    expect(labels.some((l) => l.includes('Поворот'))).toBe(true);
    // The ordinary grid form's own fields must NOT appear for a house spot — this form is deliberately
    // narrower (no raw X/Y/rotation, no Color — see this module's own header).
    expect(labels).not.toContain('X');
    expect(labels).not.toContain('Y');
    expect(labels).not.toContain('Color');
    expect(el.querySelectorAll('input[type=color]')).toHaveLength(0);
  });

  it('editing Size resizes the grid to cols*HOUSE_SPOT_CELL_SIZE at the fixed house-spot cell size', () => {
    const { map, grid, lc } = setupHouseSpot();
    const tools = fakeTools();
    tools.selectedId = grid.id;
    const el = document.createElement('div');
    const onChange = vi.fn();
    const view = new InspectorView(el, map, tools, lc, onChange);
    view.render();

    const sizeInput = [...el.querySelectorAll('input[type=number]')][0]; // Size is the form's first field
    sizeInput.value = '130';
    sizeInput.dispatchEvent(new Event('change'));

    const updated = map.findById(grid.id);
    expect(updated.size).toBe(130);
    const cols = Math.round(130 / HOUSE_SPOT_CELL_SIZE);
    expect(updated.width).toBe(cols * HOUSE_SPOT_CELL_SIZE);
    expect(updated.height).toBe(cols * HOUSE_SPOT_CELL_SIZE);
    expect(updated.cellSize).toBe(HOUSE_SPOT_CELL_SIZE);
    expect(onChange).toHaveBeenCalled();
  });

  it('editing an offset field repositions the shape via the shared houseTransformAt formula, writing straight onto the shape (no regenerateCity call)', () => {
    const { map, grid, lc, site, houseCount, houseDistance } = setupHouseSpot();
    const tools = fakeTools();
    tools.selectedId = grid.id;
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const numberInputs = [...el.querySelectorAll('input[type=number]')];
    const distanceOffsetInput = numberInputs[1]; // Size, then distanceOffset, angleOffsetDeg, rotationOffsetDeg
    distanceOffsetInput.value = '40';
    distanceOffsetInput.dispatchEvent(new Event('change'));

    const updated = map.findById(grid.id);
    const expected = houseTransformAt(site, 0, houseCount, houseDistance, 40, 0, 0);
    expect(updated.distanceOffset).toBe(40);
    expect(updated.centerX).toBe(expected.x);
    expect(updated.centerY).toBe(expected.y);
    expect(updated.rotationDeg).toBe(expected.rotationDeg);
  });

  it('editing angleOffsetDeg and rotationOffsetDeg fields each independently recompute the shape\'s position/rotation', () => {
    const { map, grid, lc, site, houseCount, houseDistance } = setupHouseSpot();
    const tools = fakeTools();
    tools.selectedId = grid.id;
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const numberInputs = [...el.querySelectorAll('input[type=number]')];
    const angleOffsetInput = numberInputs[2];
    angleOffsetInput.value = '45';
    angleOffsetInput.dispatchEvent(new Event('change'));

    let updated = map.findById(grid.id);
    let expected = houseTransformAt(site, 0, houseCount, houseDistance, 0, 45, 0);
    expect(updated.angleOffsetDeg).toBe(45);
    expect(updated.centerX).toBe(expected.x);
    expect(updated.centerY).toBe(expected.y);

    // Re-render to pick up the fresh value, then edit rotationOffsetDeg on top of it.
    view.render();
    const rotationOffsetInput = [...el.querySelectorAll('input[type=number]')][3];
    rotationOffsetInput.value = '20';
    rotationOffsetInput.dispatchEvent(new Event('change'));

    updated = map.findById(grid.id);
    expected = houseTransformAt(site, 0, houseCount, houseDistance, 0, 45, 20);
    expect(updated.rotationOffsetDeg).toBe(20);
    expect(updated.rotationDeg).toBe(expected.rotationDeg);
  });
});

describe('InspectorView Locations-tab cell bulk edit', () => {
  it('shows an empty-selection message when no cells are selected', () => {
    const map = new MapModel();
    const tools = fakeTools('locations');
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, fakeLc(), () => {});

    view.render();
    expect(el.querySelector('.empty')).toBeTruthy();
  });

  it('changing Type applies setCellType to EVERY currently-selected cell', () => {
    const map = new MapModel();
    const tools = fakeTools('locations');
    const lc = fakeLc();
    lc.selectedCellIndexes = new Set([3, 5]);
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const select = el.querySelector('select');
    select.value = 'farmland';
    select.dispatchEvent(new Event('change'));

    expect(lc.setCellType).toHaveBeenCalledWith(map, 3, 'farmland', {});
    expect(lc.setCellType).toHaveBeenCalledWith(map, 5, 'farmland', {});
    expect(lc.setCellType).toHaveBeenCalledTimes(2);
  });

  it('changing Biome applies setCellBiome to EVERY currently-selected cell', () => {
    const map = new MapModel();
    const tools = fakeTools('locations');
    const lc = fakeLc();
    lc.selectedCellIndexes = new Set([1, 2]);
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});
    view.render();

    const biomeInput = el.querySelector('input[type=text]');
    biomeInput.value = 'swamp';
    biomeInput.dispatchEvent(new Event('change'));

    expect(lc.setCellBiome).toHaveBeenCalledWith(map, 1, 'swamp');
    expect(lc.setCellBiome).toHaveBeenCalledWith(map, 2, 'swamp');
    expect(lc.setCellBiome).toHaveBeenCalledTimes(2);
  });

  it('the Type/Biome fields reflect the FIRST selected cell\'s current zone', () => {
    const map = new MapModel();
    const tools = fakeTools('locations');
    const lc = fakeLc();
    lc.selectedCellIndexes = new Set([3]);
    lc.worldLayout.zoneForCell = (i) => (i === 3 ? { type: 'pasture', biome: 'coastal' } : null);
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, lc, () => {});

    view.render();

    expect(el.querySelector('select').value).toBe('pasture');
    expect(el.querySelector('input[type=text]').value).toBe('coastal');
  });
});
