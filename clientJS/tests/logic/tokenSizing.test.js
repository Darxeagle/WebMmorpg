import { describe, it, expect } from 'vitest';
import * as T from '../../src/logic/tokenSizing.js';

const v = (x, y) => ({ x, y });

describe('computeHaloDrawSize', () => {
    it('grows a halo naturally smaller than the sprite up to sprite+padding (Whispering Moth style)', () => {
        expect(T.computeHaloDrawSize(v(62, 52), v(72, 57), 4)).toEqual(v(80, 65));
    });

    it('keeps a halo already bigger than sprite+padding at its native size (Wounded Scout style)', () => {
        expect(T.computeHaloDrawSize(v(48, 86), v(35, 72), 4)).toEqual(v(48, 86));
    });

    it('treats the axes independently', () => {
        expect(T.computeHaloDrawSize(v(70, 48), v(72, 44), 4)).toEqual(v(80, 52));
    });

    it('falls back when the halo is not loaded or the reference is unknown', () => {
        const none = v(0, 0);
        expect(T.computeHaloDrawSize(none, v(72, 57))).toBe(none);
        expect(T.computeHaloDrawSize(v(48, 86), v(0, 0))).toEqual(v(48, 86));
        expect(T.computeHaloDrawSize(v(48, 86), null)).toEqual(v(48, 86));
    });
});

describe('quad geometry', () => {
    it('the quad is the halo rect or the padded sprite', () => {
        expect(T.quadSize(v(72, 57), v(62, 52))).toEqual(v(80, 65));
        expect(T.quadSize(v(35, 72), v(48, 86))).toEqual(v(48, 86));
        expect(T.quadSize(v(29, 72), v(0, 0))).toEqual(v(37, 80));
        expect(T.quadSize(v(6, 10), v(0, 0), 2)).toEqual(v(10, 14));
        expect(T.quadSize(v(0, 0), v(48, 86))).toEqual(v(0, 0));
    });

    it('the quad is centred on the sprite whose bottom is the feet', () => {
        const sprite = v(64, 72);
        const quad = v(77, 85);
        expect(T.spriteRect(sprite)).toEqual({ x: -32, y: 0, w: 64, h: 72 });
        expect(T.belowFeet(sprite, quad)).toBeCloseTo(6.5, 6);
        const r = T.quadRect(sprite, quad);
        expect(r).toEqual({ x: -38.5, y: -6.5, w: 77, h: 85 });
        expect(r.y + r.h / 2).toBeCloseTo(36, 6);
        expect(T.quadRect(v(29, 72), v(37, 80))).toEqual({ x: -18.5, y: -4, w: 37, h: 80 });
    });

    it('the sprite sits in the middle of the quad in UV space', () => {
        const uv = T.spriteUvRect(v(64, 72), v(80, 80));
        expect(uv.x).toBeCloseTo(0.1, 6);
        expect(uv.y).toBeCloseTo(0.05, 6);
        expect(uv.w).toBeCloseTo(0.8, 6);
        expect(uv.h).toBeCloseTo(0.9, 6);
        expect(T.spriteUvRect(v(10, 10), v(0, 0))).toEqual({ x: 0, y: 0, w: 1, h: 1 });
        // consistent with uvOf over the real rects
        const quad = T.quadRect(v(64, 72), v(80, 80));
        const viaRects = T.uvOf(T.spriteRect(v(64, 72)), quad);
        expect(viaRects.x).toBeCloseTo(uv.x, 6);
        expect(viaRects.y).toBeCloseTo(uv.y, 6);
        expect(viaRects.w).toBeCloseTo(uv.w, 6);
        expect(viaRects.h).toBeCloseTo(uv.h, 6);
    });

    it('a fallback disc is a sprite of its diameter standing on the feet', () => {
        const d = v(26, 26);
        expect(T.spriteRect(d)).toEqual({ x: -13, y: 0, w: 26, h: 26 });
        const quad = T.quadSize(d, v(0, 0), T.DISC_PAD_PX);
        expect(T.quadRect(d, quad)).toEqual({ x: -15, y: -2, w: 30, h: 30 });
    });

    it('growForShadow only ever grows the quad and keeps it symmetric', () => {
        const sprite = T.spriteRect(v(30, 72));
        const quad = T.quadRect(v(30, 72), v(38, 80));
        const grown = T.growForShadow(quad, sprite, v(0.5, 0.25), 3);
        expect(grown.x).toBeCloseTo(-(grown.x + grown.w), 6);
        expect(grown.w).toBeGreaterThanOrEqual(quad.w);
        expect(grown.y).toBeLessThanOrEqual(quad.y);
        expect(grown.y + grown.h).toBeCloseTo(quad.y + quad.h, 6); // the top is kept
    });
});

describe('ring and shadow radii', () => {
    it('follow the body width with their clamps', () => {
        expect(T.ringRadius(40)).toBeCloseTo(18, 6);
        expect(T.ringRadius(6)).toBeCloseTo(12, 6);
        expect(T.ringRadius(200)).toBeCloseTo(44, 6);
        expect(T.discRingRadius(13)).toBeCloseTo(16, 6);
        expect(T.shadowRadius(40)).toBeCloseTo(16, 6);
        expect(T.shadowRadius(5)).toBeCloseTo(8, 6);
        expect(T.shadowRadius(200)).toBeCloseTo(36, 6);
        for (const w of [12, 29, 64, 72, 98]) expect(T.shadowRadius(w)).toBeLessThan(T.ringRadius(w));
    });

    it('the footprint shadow is the shadow of the sprite width that ring belongs to', () => {
        expect(T.footprintShadowRadius(18)).toBeCloseTo(T.shadowRadius(40), 6);
    });

    it('the constants equal Godot token_sizing.gd', () => {
        expect([T.HALO_PADDING_PX, T.DISC_PAD_PX, T.RING_WIDTH_FACTOR, T.RING_MIN_PX, T.RING_MAX_PX, T.DISC_RING_GAP_PX,
            T.SHADOW_WIDTH_FACTOR, T.SHADOW_MIN_PX, T.SHADOW_MAX_PX]).toEqual([4, 2, 0.45, 12, 44, 3, 0.4, 8, 36]);
    });
});
