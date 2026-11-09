import { describe, it, expect } from 'vitest';
import { timerProgress } from '../../src/logic/swingMath.js';
import { ActorModel } from '../../src/model/actorModel.js';

describe('timerProgress', () => {
    it('is -1 when there is no active timer (null or the model\'s -1)', () => {
        expect(timerProgress(null, null, 1000)).toBe(-1);
        const a = new ActorModel();
        expect(timerProgress(a.castStart, a.castEnd, 1000)).toBe(-1);
        expect(timerProgress(a.channelStart, a.channelEnd, 1000)).toBe(-1);
    });

    it('is -1 once the timer has fully ended and for a zero-or-negative span', () => {
        expect(timerProgress(1000, 1800, 1800)).toBe(-1);
        expect(timerProgress(1000, 1800, 2000)).toBe(-1);
        expect(timerProgress(1000, 1000, 1000)).toBe(-1);
        expect(timerProgress(1000, 900, 950)).toBe(-1);
    });

    it('reports 0 at the start, 0.5 at the midpoint, almost 1 near the end, and clamps before the start to 0', () => {
        expect(timerProgress(1000, 1800, 1000)).toBeCloseTo(0);
        expect(timerProgress(1000, 1800, 1400)).toBeCloseTo(0.5);
        const near = timerProgress(1000, 1800, 1799);
        expect(near).toBeGreaterThan(0.99);
        expect(near).toBeLessThan(1);
        expect(timerProgress(1000, 1800, 999)).toBe(0);
    });

    it('a channel must not look like a cast: the two pairs of fields are read separately', () => {
        const a = new ActorModel();
        a.setChannel(1000, 1800);
        expect(timerProgress(a.channelStart, a.channelEnd, 1400)).toBeCloseTo(0.5);
        expect(timerProgress(a.castStart, a.castEnd, 1400)).toBe(-1);
    });
});
