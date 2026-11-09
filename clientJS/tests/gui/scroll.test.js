import { describe, it, expect } from 'vitest';
import { ScrollState, MIN_VELOCITY } from '../../src/gui/core/scroll.js';

describe('ScrollState', () => {
    it('clamps the offset to 0..max', () => {
        const s = new ScrollState();
        s.setMax(100);
        s.scrollTo(150);
        expect(s.offset).toBe(100);
        s.scrollBy(-500);
        expect(s.offset).toBe(0);
        s.scrollTo(80);
        s.setMax(50);
        expect(s.offset).toBe(50);
    });
    it('drag moves and keeps a velocity for momentum', () => {
        const s = new ScrollState();
        s.setMax(1000);
        s.beginDrag();
        for (let i = 0; i < 5; i++) s.drag(10, 16);
        expect(s.offset).toBe(50);
        s.release(0);
        expect(s.moving).toBe(true);
        const before = s.offset;
        expect(s.step(16)).toBe(true);
        expect(s.offset).toBeGreaterThan(before);
    });
    it('momentum decays to a stop and a held finger kills it', () => {
        const s = new ScrollState();
        s.setMax(100000);
        s.beginDrag();
        s.drag(10, 16);
        s.release(0);
        let n = 0;
        while (s.step(16) && n++ < 2000);
        expect(s.velocity).toBe(0);
        s.beginDrag();
        s.drag(10, 16);
        s.release(200); // lifted long after the last move
        expect(s.velocity).toBe(0);
    });
    it('stops at the end and tiny velocities do not fling', () => {
        const s = new ScrollState();
        s.setMax(10);
        s.beginDrag();
        s.drag(8, 16);
        s.release(0);
        s.step(16);
        s.step(16);
        s.step(16);
        expect(s.offset).toBe(10);
        expect(s.velocity).toBe(0);
        const t = new ScrollState();
        t.setMax(100);
        t.beginDrag();
        t.drag(0.1, 100);
        t.release(0);
        expect(Math.abs(t.velocity)).toBeLessThan(MIN_VELOCITY + 1);
        expect(t.moving).toBe(false);
    });
    it('does not step while dragging', () => {
        const s = new ScrollState();
        s.setMax(100);
        s.beginDrag();
        expect(s.step(16)).toBe(false);
    });
});
