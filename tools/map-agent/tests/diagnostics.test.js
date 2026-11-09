import { describe, it, expect } from 'vitest';
import { diag } from '../lib/kernel/diagnostics.js';

describe('diag()', () => {
  it('builds a plain diagnostic with the catalogue level and a default where', () => {
    const d = diag('DOC-001', 'no working copy');
    expect(d).toEqual({ level: 'error', code: 'DOC-001', message: 'no working copy', where: { kind: 'map' } });
  });

  it('carries an aggregated finding: count plus a few more places, omitted when absent or empty', () => {
    const d = diag('TERR-101', '50 shapes lie partly outside the territory', {
      where: { kind: 'colorZone', id: 'a', x: 1, y: 2 },
      count: 50,
      examples: [{ kind: 'colorZone', id: 'b', x: 3, y: 4 }],
    });
    expect(d.count).toBe(50);
    expect(d.examples).toEqual([{ kind: 'colorZone', id: 'b', x: 3, y: 4 }]);
    const plain = diag('TERR-101', 'one', { examples: [] });
    expect('count' in plain).toBe(false);
    expect('examples' in plain).toBe(false);
  });

  it('throws on an unregistered code so typos cannot ship', () => {
    expect(() => diag('ZZZ-999', 'x')).toThrow(/unregistered/);
  });
});
