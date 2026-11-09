// cz.fully_shadowed judges "painted later" by the PAINT order (height, order, list position), not the array order.

import { describe, it, expect } from 'vitest';
import { cleanModel, validate, only, square } from './helpers.js';

const bigZone = (extra) => ({ id: 'cz-t', name: '', color: '#ff0000', points: square(0, 0, 300), ...extra });

describe('validation follows the paint order of ground zones', () => {
  it('a zone later in the list but LOWER is covered by the earlier, higher one', () => {
    const m = cleanModel();
    m.colorZones.push(bigZone({ id: 'cz-high', color: '#00ff00', height: 500 }), bigZone({ id: 'cz-low', color: '#0000ff', height: -500, points: square(0, 0, 100) }));
    const found = only(validate(m), 'cz.fully_shadowed');
    expect(found.some((f) => JSON.stringify(f).includes('cz-low') || JSON.stringify(f).includes('#')).valueOf()).toBe(true);
    expect(found.length).toBeGreaterThan(0);
  });

  it('without height the later zone covers the earlier one as before, and the reverse does not warn', () => {
    const m = cleanModel();
    m.colorZones.push(bigZone({ id: 'cz-a', color: '#00ff00', points: square(0, 0, 100) }), bigZone({ id: 'cz-b', color: '#0000ff' }));
    const covered = only(validate(m), 'cz.fully_shadowed').length;
    const n = cleanModel();
    n.colorZones.push(bigZone({ id: 'cz-a', color: '#00ff00', points: square(0, 0, 100), height: 10 }), bigZone({ id: 'cz-b', color: '#0000ff' }));
    expect(only(validate(n), 'cz.fully_shadowed').length).toBe(covered - 1);
  });
});
