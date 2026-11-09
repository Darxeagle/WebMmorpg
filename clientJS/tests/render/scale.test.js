import { describe, it, expect } from 'vitest';
import { ScaleController, effectiveLadder, startRung } from '../../src/render/scale.js';

function feed(ctl, ms, count, t0, cpu = ms * 0.3) {
    let t = t0;
    let changed = 0;
    for (let i = 0; i < count; i++) {
        t += ms;
        const r = ctl.frame(ms, t, cpu);
        if (r) changed = r;
    }
    return { t, changed };
}

describe('ladder', () => {
    it('clamps to the device pixel ratio and drops duplicates', () => {
        expect(effectiveLadder(3)).toEqual([3, 2.55, 2.1]);
        expect(effectiveLadder(1)).toEqual([1, 0.85, 0.7]);
        expect(effectiveLadder(1.5)).toEqual([1.5, 1.27, 1.05]);
    });
    it('starts on top for strong devices, else at 1.5', () => {
        const l = effectiveLadder(2);
        expect(startRung(l, true, null)).toBe(0);
        expect(l[startRung(l, false, null)]).toBe(l[0]);
        expect(l[startRung(l, true, l[1])]).toBe(l[1]);
    });
});

describe('ScaleController', () => {
    it('stays put at a steady 60 fps', () => {
        const c = new ScaleController({ graceFrames: 0, dpr: 2, strong: true });
        const r = feed(c, 16.7, 600, 0);
        expect(r.changed).toBe(0);
        expect(c.scale).toBe(2);
    });
    it('goes one rung down after two slow windows, and not twice within 4 s', () => {
        const c = new ScaleController({ graceFrames: 0, dpr: 2, strong: true });
        let r = feed(c, 16.7, 30, 0); // learn the interval
        r = feed(c, 30, 120, r.t);
        expect(r.changed).toBe(1.7);
        r = feed(c, 30, 60, r.t); // 1.8 s later: too soon for another change
        expect(c.scale).toBe(1.7);
        r = feed(c, 30, 400, r.t);
        expect(c.scale).toBeLessThan(1.7);
    });
    it('goes back up after 10 s of headroom, but not after two downs in a minute', () => {
        const c = new ScaleController({ graceFrames: 0, dpr: 2, strong: false, remembered: 1.7 }); // starts on the remembered rung
        let r = feed(c, 16.7, 30, 0);
        r = feed(c, 16.7, 60 * 12, r.t); // 12 s steady
        expect(c.scale).toBe(2);
        const d = new ScaleController({ graceFrames: 0, dpr: 2, strong: true });
        r = feed(d, 16.7, 30, 0);
        r = feed(d, 30, 120, r.t);
        r = feed(d, 30, 400, r.t);
        const rung = d.rung;
        expect(rung).toBeGreaterThanOrEqual(2);
        r = feed(d, 16.7, 60 * 12, r.t);
        expect(d.rung).toBe(rung); // blocked: two downs within the last minute
    });
    it('ignores hitches over 250 ms', () => {
        const c = new ScaleController({ graceFrames: 0, dpr: 2, strong: true });
        feed(c, 16.7, 30, 0);
        for (let i = 0; i < 200; i++) expect(c.frame(400, 10000 + i * 400)).toBe(0);
        expect(c.scale).toBe(2);
    });
});
