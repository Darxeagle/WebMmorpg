import { describe, it, expect } from 'vitest';
import { hpTier, hpColor, HP_COLOR_FULL, HP_COLOR_MID, HP_COLOR_LOW } from '../../src/logic/hpTier.js';

describe('hpTier', () => {
    it('green above 50 %, yellow above 20 %, red at or below 20 % (the DOM bar and the world plate share it)', () => {
        expect(hpTier(1)).toBe('full');
        expect(hpTier(0.51)).toBe('full');
        expect(hpTier(0.5)).toBe('mid');
        expect(hpTier(0.21)).toBe('mid');
        expect(hpTier(0.2)).toBe('low');
        expect(hpTier(0)).toBe('low');
    });

    it('the plate colour follows the same tiers', () => {
        expect(hpColor(0.9)).toBe(HP_COLOR_FULL);
        expect(hpColor(0.4)).toBe(HP_COLOR_MID);
        expect(hpColor(0.1)).toBe(HP_COLOR_LOW);
    });
});
