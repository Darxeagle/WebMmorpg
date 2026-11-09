// @vitest-environment happy-dom
//
// InspectorView's optional "Feather (px)" / "Edge strength" rows on a colour zone and a road: an empty box means "not set" (the key is deleted),
// a number in range is stored, anything else is ignored.
import { describe, it, expect, vi } from 'vitest';
import { InspectorView } from '../src/view/InspectorView.js';
import { MapModel } from '../src/model/MapModel.js';

const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
const lc = { worldLayout: { zoneForCell: () => null }, selectedCellIndexes: new Set() };

function open(map, shape) {
  const el = document.createElement('div');
  const onChange = vi.fn();
  new InspectorView(el, map, { view: 'gameplay', selectedId: shape.id }, lc, onChange).render();
  const inputOf = (label) => [...el.querySelectorAll('.row')].find((r) => r.querySelector('label')?.textContent === label)?.querySelector('input');
  return { el, onChange, feather: inputOf('Feather (px)'), edge: inputOf('Edge strength') };
}
const type = (input, text) => {
  input.value = text;
  input.dispatchEvent(new Event('change'));
};

describe('InspectorView ground edge rows', () => {
  it('a colour zone without the fields shows two empty boxes; typing sets the key, clearing removes it, out-of-range input is ignored', () => {
    const map = new MapModel();
    const zone = map.addColorZone(sq, '#6f8a51');
    const { feather, edge, onChange } = open(map, zone);
    expect(feather.value).toBe('');
    expect(edge.value).toBe('');

    type(feather, '96');
    type(edge, '0.4');
    expect([zone.feather, zone.edge]).toEqual([96, 0.4]);
    type(feather, '300');
    type(edge, '2');
    expect([zone.feather, zone.edge]).toEqual([96, 0.4]);
    type(feather, '0');
    expect(zone.feather).toBe(0);
    type(feather, '');
    type(edge, '');
    expect('feather' in zone || 'edge' in zone).toBe(false);
    expect(onChange).toHaveBeenCalled();
  });

  it('a road shows the rows pre-filled from its fields', () => {
    const map = new MapModel();
    const road = map.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20, '#c19667');
    road.feather = 56;
    road.edge = 1;
    const { feather, edge } = open(map, road);
    expect([feather.value, edge.value]).toEqual(['56', '1']);
  });
});
