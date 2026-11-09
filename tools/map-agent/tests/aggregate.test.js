import { describe, it, expect } from 'vitest';
import { aggregateByCode, rankDiagnostic } from '../lib/kernel/aggregate.js';
import { diag } from '../lib/kernel/diagnostics.js';
import '../lib/ops/codes.js';

const d = (code, message, where, extra = {}) => diag(code, message, { where, ...extra });

describe('aggregateByCode', () => {
  it('a code that occurs once is returned untouched (same object), order unchanged', () => {
    const list = [d('OPS-101', 'a', { kind: 'rect' }), d('OPS-103', 'b', { kind: 'rect' }), d('OPS-112', 'c', { kind: 'batch' })];
    const out = aggregateByCode(list);
    expect(out).toHaveLength(3);
    out.forEach((x, i) => expect(x).toBe(list[i]));
  });

  it('repeats of one code become ONE diagnostic at the place of the first: count, the worst where, up to 3 examples, the hint kept', () => {
    const list = [
      d('OPS-101', 'first', { kind: 'rect', x: 1, y: 1 }, { hint: 'h' }),
      d('OPS-103', 'other', { kind: 'rect' }),
      rankDiagnostic(d('OPS-101', 'worst', { kind: 'rect', x: 2, y: 2 }, { hint: 'h' }), 0.9),
      rankDiagnostic(d('OPS-101', 'mild', { kind: 'rect', x: 3, y: 3 }, { hint: 'h' }), 0.1),
      d('OPS-101', 'x4', { kind: 'rect', x: 4, y: 4 }, { hint: 'h' }),
      d('OPS-101', 'x5', { kind: 'rect', x: 5, y: 5 }, { hint: 'h' }),
    ];
    const out = aggregateByCode(list);
    expect(out.map((x) => x.code)).toEqual(['OPS-101', 'OPS-103']);
    expect(out[0]).toMatchObject({ level: 'warn', count: 5, where: { x: 2, y: 2 }, hint: 'h' });
    expect(out[0].message).toBe('worst [5 findings of this kind; this is the worst, see "examples" for more]');
    expect(out[0].examples).toEqual([{ kind: 'rect', x: 1, y: 1 }, { kind: 'rect', x: 3, y: 3 }, { kind: 'rect', x: 4, y: 4 }]);
  });

  it('without ranks the first instance is the worst; errors are never merged; info stays info', () => {
    const out = aggregateByCode([d('OPS-105', 'one', { kind: 'polygon' }), d('OPS-105', 'two', { kind: 'polygon' })]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ level: 'info', count: 2 });
    expect(out[0].message.startsWith('one [')).toBe(true);
    const errors = aggregateByCode([d('OPS-005', 'e1', { kind: 'op' }), d('OPS-005', 'e2', { kind: 'op' })]);
    expect(errors.map((x) => x.message)).toEqual(['e1', 'e2']);
  });

  it('two findings at the very same place do not repeat as examples', () => {
    const where = { kind: 'rect', id: 'a', x: 1, y: 1 };
    const out = aggregateByCode([d('OPS-101', 'a', where), d('OPS-101', 'b', where)]);
    expect(out[0].count).toBe(2);
    expect(out[0].examples).toBeUndefined();
  });
});
