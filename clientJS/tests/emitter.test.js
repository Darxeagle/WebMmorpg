import { describe, it, expect } from 'vitest';
import { Emitter } from '../src/core/emitter.js';

describe('Emitter', () => {
    it('delivers events to subscribers and supports unsubscribe', () => {
        const e = new Emitter();
        const seen = [];
        const off = e.on('x', (v) => seen.push(v));
        e.emit('x', 1);
        off();
        e.emit('x', 2);
        expect(seen).toEqual([1]);
    });
});
