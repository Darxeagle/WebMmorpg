import { describe, it, expect } from 'vitest';
import { buildBuffTooltipContent } from '../../src/logic/buffTooltipText.js';
import { buildItemTooltipContent } from '../../src/logic/itemTooltipText.js';
import { computeTooltipPosition } from '../../src/logic/tooltipPosition.js';
import { objectiveTargetLabel, trackerText, rewardLine, progressRatio } from '../../src/logic/questObjectiveText.js';
import { lookupGlyph, tierColor } from '../../src/logic/questIndicatorGlyphs.js';
import { iconKey, iconPath, itemCategory, placeholderLetter, CATEGORY } from '../../src/logic/itemIcons.js';
import * as fmt from '../../src/logic/fmt.js';
import * as plateFade from '../../src/logic/plateFade.js';

describe('buildBuffTooltipContent', () => {
    it('falls back to the raw buffId when there is no catalog entry or status label', () => {
        const content = buildBuffTooltipContent('rallying_cry_buff', 1, 1000, 5000, 1000, null, null);
        expect(content.name).toBe('rallying_cry_buff');
        expect(content.lines).toEqual([]);
    });

    it('uses the status label, then the catalog name, then the id', () => {
        const cat = { name: 'Frost Nova', tooltipLines: [{ depth: 0, text: 'Roots nearby enemies' }] };
        expect(buildBuffTooltipContent('frost', 1, 0, 5000, 0, cat, 'Rooted').name).toBe('Rooted');
        expect(buildBuffTooltipContent('frost', 1, 0, 5000, 0, cat, null).name).toBe('Frost Nova');
        expect(buildBuffTooltipContent('frost', 1, 0, 5000, 0, null, null).name).toBe('frost');
    });

    it('passes catalog lines through and tolerates null tooltipLines', () => {
        const lines = [{ depth: 0, text: '+10 attack' }];
        expect(buildBuffTooltipContent('b', 1, 1000, 5000, 1000, { name: 'x', tooltipLines: lines }, null).lines).toEqual(lines);
        expect(buildBuffTooltipContent('b', 1, 1000, 5000, 1000, { name: 'x', tooltipLines: null }, 'Rooted').lines).toEqual([]);
    });

    it('meta has the remaining seconds and the stacks above one', () => {
        expect(buildBuffTooltipContent('b', 1, 1000, 5000, 3000, null, null).meta).toBe('2.0s');
        expect(buildBuffTooltipContent('b', 1, 1000, 5000, 9000, null, null).meta).toBe('');
        expect(buildBuffTooltipContent('b', 3, 1000, 5000, 9000, null, null).meta).toBe('3 stacks');
        expect(buildBuffTooltipContent('b', 4, 1000, 5000, 3000, null, null).meta).toBe('2.0s · 4 stacks');
        expect(buildBuffTooltipContent('b', 3, 0, 10000, 2500, {}, null).meta).toBe('7.5s · 3 stacks');
    });

    it('hides the countdown of a zone-managed buff with a many-hours duration', () => {
        const day = 24 * 3600 * 1000;
        expect(buildBuffTooltipContent('hazard_slow', 1, 0, day, 0, null, 'Slowed', -30).meta).toBe('');
        expect(buildBuffTooltipContent('b', 1, 1000, 1000 + 59 * 60 * 1000, 1000, null, null).meta).toBe('3540.0s');
    });

    it('synthesizes the Slow power line after the catalog lines', () => {
        const cat = { name: 'hazard_slow', tooltipLines: [{ depth: 0, text: 'Swamp' }] };
        const c = buildBuffTooltipContent('hazard_slow', 1, 0, 5000, 0, cat, 'Slowed', -30);
        expect(c.lines).toEqual([{ depth: 0, text: 'Swamp' }, { depth: 0, text: 'Movement speed: -30%' }]);
        expect(buildBuffTooltipContent('h', 1, 0, 5000, 0, null, 'Slowed', 20).lines).toContainEqual({ depth: 0, text: 'Movement speed: +20%' });
        expect(buildBuffTooltipContent('h', 1, 0, 5000, 0, null, 'Slowed', 1).lines).toEqual([]);
        expect(buildBuffTooltipContent('h', 1, 0, 5000, 0, null, 'Rooted', -30).lines).toEqual([]);
    });

    it('does not mutate the catalog lines', () => {
        const lines = [{ depth: 0, text: 'a' }];
        buildBuffTooltipContent('h', 1, 0, 5000, 0, { tooltipLines: lines }, 'Slowed', -30);
        expect(lines.length).toBe(1);
    });
});

describe('buildItemTooltipContent', () => {
    it('stats, description and price', () => {
        const c = buildItemTooltipContent({ name: 'Iron Sword', price: 40, description: 'Sturdy.', itemStats: { attackDamage: 5 } });
        expect(c.name).toBe('Iron Sword');
        expect(c.meta).toBe('40 gold');
        expect(c.lines).toEqual([{ depth: 0, text: 'Attack Damage: +5' }, { depth: 0, text: 'Sturdy.' }]);
    });

    it('free items and empty input', () => {
        const free = buildItemTooltipContent({ name: 'Junk', price: 0, description: null, itemStats: null });
        expect(free.meta).toBe('');
        expect(free.lines).toEqual([]);
        expect(buildItemTooltipContent({}).name).toBe('');
        expect(buildItemTooltipContent(null)).toEqual({ name: '', meta: '', lines: [] });
    });
});

describe('computeTooltipPosition', () => {
    const W = 1920;
    const H = 1080;

    it('places the tooltip 16px right / below the cursor when it fits', () => {
        expect(computeTooltipPosition(500, 400, 200, 100, W, H)).toEqual({ x: 516, y: 416 });
    });

    it('flips on the overflowing axis, or both in a corner', () => {
        expect(computeTooltipPosition(1850, 400, 200, 100, W, H)).toEqual({ x: 1850 - 200 - 16, y: 416 });
        expect(computeTooltipPosition(500, 1040, 200, 100, W, H)).toEqual({ x: 516, y: 1040 - 100 - 16 });
        expect(computeTooltipPosition(1900, 1060, 200, 100, W, H)).toEqual({ x: 1900 - 200 - 16, y: 1060 - 100 - 16 });
    });

    it('uses the plain offset at the top-left corner and clamps to the 8px margin when the tooltip is bigger than the viewport', () => {
        expect(computeTooltipPosition(0, 0, 200, 100, W, H)).toEqual({ x: 16, y: 16 });
        expect(computeTooltipPosition(500, 400, 2000, 1200, W, H)).toEqual({ x: 8, y: 8 });
    });
});

describe('questObjectiveText', () => {
    it('objective label', () => {
        expect(objectiveTargetLabel({ objectiveKind: 'Kill', objectiveTargetName: 'Keltir' })).toBe('Kill: Keltir');
        expect(objectiveTargetLabel({ objectiveKind: 'Talk', objectiveTargetName: 'Mara' })).toBe('Talk to: Mara');
        expect(objectiveTargetLabel({ objectiveKind: 'Track', objectiveTargetName: null })).toBeNull();
        expect(objectiveTargetLabel({ objectiveKind: 'Track', objectiveTargetName: '' })).toBeNull();
        expect(objectiveTargetLabel({ objectiveKind: 'Weird', objectiveTargetName: 'X' })).toBe('Target: X');
        expect(objectiveTargetLabel({ objectiveKind: 'toString', objectiveTargetName: 'X' })).toBe('Target: X');
    });

    it('tracker text', () => {
        expect(trackerText({ objectiveKind: 'Kill', objectiveTargetName: 'Keltir', progress: 0, target: 3 })).toBe('Kill: Keltir (0/3)');
        expect(trackerText({ progress: 1, target: 2 })).toBe('(1/2)');
    });

    it('reward line', () => {
        expect(rewardLine({ rewardExp: 50, rewardGold: 20, rewardItemName: 'Wolf Pelt', rewardItemCount: 3 }))
            .toBe('Reward: 50 exp, 20 gold, Wolf Pelt x3');
        expect(rewardLine({ rewardGold: 5 })).toBe('Reward: 5 gold');
        expect(rewardLine({ rewardItemName: 'Pelt' })).toBe('Reward: Pelt x1');
        expect(rewardLine({})).toBe('');
        expect(rewardLine({ rewardExp: 0, rewardGold: 0, rewardItemName: null })).toBe('');
    });

    it('progress ratio', () => {
        expect(progressRatio({})).toBe(-1);
        expect(progressRatio({ progress: 1, target: 4 })).toBe(0.25);
        expect(progressRatio({ progress: 9, target: 4 })).toBe(1);
        expect(progressRatio({ progress: 1, target: 0 })).toBe(0);
    });
});

describe('questIndicatorGlyphs / itemIcons', () => {
    it('glyph lookup', () => {
        expect(lookupGlyph('GoldExclamation')).toEqual({ glyph: '!', tier: 'gold' });
        expect(lookupGlyph('GrayQuestion')).toEqual({ glyph: '?', tier: 'gray' });
        expect(lookupGlyph(null)).toBeNull();
        expect(lookupGlyph('Nonsense')).toBeNull();
        expect(lookupGlyph('toString')).toBeNull();
        expect(tierColor('gold')).toBe('#ffe066');
        expect(tierColor('gray')).toBe('#999999');
    });

    it('item icons are image ids: a valid snake_case key or none, never an emoji', () => {
        expect(iconKey({ icon: 'iron_sword' })).toBe('iron_sword');
        expect(iconKey({ icon: ' health_potion ' })).toBe('health_potion');
        expect(iconKey({ icon: '../x' })).toBe('');
        expect(iconKey({ icon: 'Iron Sword' })).toBe('');
        expect(iconKey({})).toBe('');
        expect(iconKey(null)).toBe('');
        expect(iconPath('iron_sword')).toBe('/icons/items/iron_sword.png');
    });

    it('the placeholder is decided by category and the first letter of the name', () => {
        expect(itemCategory({ equipSlot: 'Weapon' })).toBe(CATEGORY.WEAPON);
        expect(itemCategory({ equipSlot: 'Armor' })).toBe(CATEGORY.ARMOR);
        expect(itemCategory({ use: { healHp: 5 } })).toBe(CATEGORY.CONSUMABLE);
        expect(itemCategory({ use: null })).toBe(CATEGORY.MATERIAL);
        expect(itemCategory({})).toBe(CATEGORY.MATERIAL);
        expect(placeholderLetter({ name: 'iron Sword' })).toBe('I');
        expect(placeholderLetter({ name: "'Warden's" })).toBe('W');
        expect(placeholderLetter({ name: '' })).toBe('?');
        expect(placeholderLetter(null)).toBe('?');
    });
});

describe('fmt', () => {
    it('num / seconds / ratio', () => {
        expect(fmt.num(33)).toBe('33');
        expect(fmt.num(33.5)).toBe('33.5');
        expect(fmt.num(1.239)).toBe('1.24');
        expect(fmt.num(-2.5)).toBe('-2.5');
        expect(fmt.num(null)).toBe('-');
        expect(fmt.seconds(1500)).toBe('1.5');
        expect(fmt.ratio(5, 10)).toBe(0.5);
        expect(fmt.ratio(5, 0)).toBe(0);
        expect(fmt.ratio(50, 10)).toBe(1);
        expect(fmt.roundAway(-2.5)).toBe(-3);
        expect(fmt.roundAway(2.5)).toBe(3);
    });
});

describe('plateFade', () => {
    it('walks toward the target at a fixed rate and never overshoots', () => {
        expect(plateFade.target(true)).toBe(0.2);
        expect(plateFade.target(false)).toBe(1);
        expect(plateFade.step(1, true, 0.05)).toBeCloseTo(0.7, 6);
        expect(plateFade.step(1, true, 10)).toBe(0.2);
        expect(plateFade.step(0.2, false, 0.05)).toBeCloseTo(0.5, 6);
        expect(plateFade.step(0.9, false, 10)).toBe(1);
        expect(plateFade.step(0.5, true, -1)).toBe(0.5);
        // the whole fade takes (1.0 - 0.2) / 6 s
        expect(plateFade.step(1, true, 0.8 / 6)).toBeCloseTo(0.2, 6);
    });
});
