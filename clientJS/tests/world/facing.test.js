import { describe, it, expect } from 'vitest';
import { facingSector, facingLeft } from '../../src/world/worldSpace.js';

// Ports of the facing cases of clientGodot/tests/test_world_space.gd for the real (never turning) camera.
const heading = (deg) => [Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];
const sector = (h, prev, n) => (prev === undefined ? facingSector(h[0], h[1]) : facingSector(h[0], h[1], prev, n));

describe('facingLeft', () => {
    it('follows the heading against screen right and keeps the previous facing along the view axis', () => {
        expect(facingLeft(1, 0, true)).toBe(false);
        expect(facingLeft(-1, 0, false)).toBe(true);
        expect(facingLeft(0, 1, true)).toBe(true);
        expect(facingLeft(0, -1, false)).toBe(false);
        expect(facingLeft(0, 0, true)).toBe(true);
    });

    it("applies the owner's 1-degree rule to the angle off the vertical axis", () => {
        const rad = (deg) => (deg * Math.PI) / 180;
        for (const sy of [1, -1]) {
            for (const deg of [0, 0.5, 0.99]) {
                expect(facingLeft(Math.sin(rad(deg)), sy * Math.cos(rad(deg)), true), `${deg} right, ${sy}`).toBe(true);
                expect(facingLeft(-Math.sin(rad(deg)), sy * Math.cos(rad(deg)), false), `${deg} left, ${sy}`).toBe(false);
            }
            expect(facingLeft(Math.sin(rad(1.5)), sy * Math.cos(rad(1.5)), true), `1.5 right, ${sy}`).toBe(false);
            expect(facingLeft(-Math.sin(rad(1.5)), sy * Math.cos(rad(1.5)), false), `1.5 left, ${sy}`).toBe(true);
        }
        // 2 degrees was inside the old 0.05 threshold and now switches.
        expect(facingLeft(Math.sin(rad(2)), Math.cos(rad(2)), true)).toBe(false);
    });
});

describe('facingSector', () => {
    it('maps the eight compass headings', () => {
        const table = [[[0, 1], 0], [[1, 1], 1], [[1, 0], 2], [[1, -1], 3], [[0, -1], 4], [[-1, -1], 5], [[-1, 0], 6], [[-1, 1], 7]];
        for (const [h, expected] of table) expect(sector(h)).toBe(expected);
        expect(sector([0, 100])).toBe(0);
    });

    it('matches round(angle / 45) mod 8 for the exact angles', () => {
        for (const deg of [0, 45, 90, 135, 180, -135, -90, -45]) {
            expect(sector(heading(deg))).toBe((((Math.round(deg / 45)) % 8) + 8) % 8);
        }
    });

    it('holds the previous sector 6 degrees past the boundary', () => {
        for (const deg of [21, 24, 22, 27, 28.4]) expect(sector(heading(deg), 0)).toBe(0);
        expect(sector(heading(28.6), 0)).toBe(1);
        let current = sector(heading(29), 0);
        expect(current).toBe(1);
        let flips = 0;
        for (const deg of [26, 32, 27, 31, 29, 23, 35, 24]) {
            const next = sector(heading(deg), current);
            if (next !== current) flips++;
            current = next;
        }
        expect(flips).toBe(0);
        expect(sector(heading(24))).toBe(1);
    });

    it('keeps the previous sector for a zero heading, faces the viewer without one, ignores an out-of-range previous', () => {
        expect(facingSector(0, 0)).toBe(0);
        expect(facingSector(0, 0, -1)).toBe(0);
        expect(facingSector(0, 0, 5)).toBe(5);
        expect(facingSector(0.0001, 0, 3)).toBe(3);
        expect(facingSector(1, 0, 9)).toBe(2);
        expect(facingSector(1, 0, -5)).toBe(2);
    });

    it('supports another number of sectors', () => {
        expect(sector([1, 0], -1, 4)).toBe(1);
        expect(sector([0, -1], -1, 4)).toBe(2);
        expect(sector([-1, 0], -1, 4)).toBe(3);
        expect(sector([0, 1], -1, 4)).toBe(0);
    });
});
