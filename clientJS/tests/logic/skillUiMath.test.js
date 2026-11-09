import { describe, it, expect } from 'vitest';
import {
    computeCooldownRemaining, computeBuffRemaining, computeGroundTargetPreview, statusEffectLabel, levelLabelX,
    aimDashCount, computeBurst,
} from '../../src/logic/skillUiMath.js';

describe('computeCooldownRemaining', () => {
    it('returns null when no cooldown has ever been started', () => {
        expect(computeCooldownRemaining(null, 5000, 1000)).toBeNull();
        expect(computeCooldownRemaining(-1, 4000, 2000)).toBeNull();
    });

    it('returns null for a non-positive cooldown duration', () => {
        expect(computeCooldownRemaining(1000, 0, 1000)).toBeNull();
        expect(computeCooldownRemaining(1000, -100, 1000)).toBeNull();
        expect(computeCooldownRemaining(1000, 0, 1500)).toBeNull();
    });

    it('reports the full remaining duration right at cast start', () => {
        const r = computeCooldownRemaining(1000, 4000, 1000);
        expect(r.remainingMs).toBe(4000);
        expect(r.ratio).toBeCloseTo(1);
    });

    it('reports the remaining time and ratio mid-cooldown', () => {
        const r = computeCooldownRemaining(1000, 4000, 3000);
        expect(r.remainingMs).toBe(2000);
        expect(r.ratio).toBeCloseTo(0.5);
        expect(computeCooldownRemaining(1000, 4000, 2000).ratio).toBeCloseTo(0.75);
    });

    it('returns null exactly when the cooldown elapses and after', () => {
        expect(computeCooldownRemaining(1000, 4000, 5000)).toBeNull();
        expect(computeCooldownRemaining(1000, 4000, 9000)).toBeNull();
    });
});

describe('computeBuffRemaining', () => {
    it('returns null when the buff fields are missing', () => {
        expect(computeBuffRemaining(null, null, 1000)).toBeNull();
    });

    it('returns null for a non-positive duration', () => {
        expect(computeBuffRemaining(2000, 2000, 1000)).toBeNull();
        expect(computeBuffRemaining(2000, 1500, 1000)).toBeNull();
        expect(computeBuffRemaining(5, 5, 0)).toBeNull();
    });

    it('reports ratio 1 when applied and 0.5 at the midpoint', () => {
        const r = computeBuffRemaining(1000, 5000, 1000);
        expect(r.remainingMs).toBe(4000);
        expect(r.ratio).toBeCloseTo(1);
        const m = computeBuffRemaining(1000, 5000, 3000);
        expect(m.remainingMs).toBe(2000);
        expect(m.ratio).toBeCloseTo(0.5);
        expect(computeBuffRemaining(0, 10000, 2500).ratio).toBeCloseTo(0.75);
    });

    it('returns null once the buff has expired', () => {
        expect(computeBuffRemaining(1000, 5000, 5000)).toBeNull();
        expect(computeBuffRemaining(1000, 5000, 9000)).toBeNull();
    });
});

describe('computeGroundTargetPreview', () => {
    it('returns null when no skill is armed (null or empty, as in Godot)', () => {
        expect(computeGroundTargetPreview(null, 100, 200)).toBeNull();
        expect(computeGroundTargetPreview({}, 100, 200)).toBeNull();
    });

    it('bundles the skill radius with the given world position', () => {
        expect(computeGroundTargetPreview({ radius: 100 }, 250, -40)).toEqual({ x: 250, y: -40, radius: 100 });
    });

    it('defaults radius to 0 for a skill without a radius', () => {
        expect(computeGroundTargetPreview({ radius: 0 }, 10, 20)).toEqual({ x: 10, y: 20, radius: 0 });
        expect(computeGroundTargetPreview({ name: 'no radius' }, 10, 20)).toEqual({ x: 10, y: 20, radius: 0 });
    });
});

describe('aimDashCount', () => {
    it('is one dash per ~9 px of circumference, never fewer than 8', () => {
        expect(aimDashCount(80)).toBe(55);
        expect(aimDashCount(1)).toBe(8);
        expect(aimDashCount(0)).toBe(8);
    });
});

describe('computeBurst', () => {
    const burst = { radius: 50, expiresAt: 2000, durationMs: 1000 };

    it('grows from 40% and fades from 0.8 until it expires', () => {
        const start = computeBurst(burst, 1000);
        expect(start.radius).toBeCloseTo(20, 4);
        expect(start.alpha).toBeCloseTo(0.8, 4);
        const mid = computeBurst(burst, 1500);
        expect(mid.radius).toBeCloseTo(35, 4);
        expect(mid.alpha).toBeCloseTo(0.4, 4);
        expect(computeBurst(burst, 2000)).toBeNull();
        expect(computeBurst(burst, 9999)).toBeNull();
    });

    it('holds at the start before its start (clock skew)', () => {
        const early = computeBurst(burst, 0);
        expect(early.radius).toBeCloseTo(20, 4);
        expect(early.alpha).toBeCloseTo(0.8, 4);
    });

    it('a zero duration counts as 1 ms', () => {
        const instant = computeBurst({ radius: 10, expiresAt: 100, durationMs: 0 }, 99.5);
        expect(instant.radius).toBeCloseTo(7, 4);
    });
});

describe('statusEffectLabel', () => {
    it("gives frost_nova's root buff a friendly label and labels every engine status", () => {
        expect(statusEffectLabel('Root')).toBe('Rooted');
        expect(statusEffectLabel('Fear')).toBe('Feared');
        expect(statusEffectLabel('Charging')).toBe('Charging');
        expect(statusEffectLabel('Slow')).toBe('Slowed');
        expect(statusEffectLabel('Stun')).toBe('Stunned');
    });

    it('returns null for a plain buff or an unrecognized value', () => {
        for (const v of [null, undefined, '', 'SomeFutureKind', 'toString']) expect(statusEffectLabel(v)).toBeNull();
    });
});

describe('levelLabelX', () => {
    it('sits left of the default 28px bar by the default 6px gap, and follows custom width / gap', () => {
        expect(levelLabelX(100)).toBe(80);
        expect(levelLabelX(100, 40)).toBe(100 - 20 - 6);
        expect(levelLabelX(100, 28, 10)).toBe(100 - 14 - 10);
        expect(levelLabelX(100, 40, 10)).toBe(70);
    });
});
