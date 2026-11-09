import { describe, it, expect } from 'vitest';
import { repairRenderGroups } from '../../src/render/renderGroupRepair.js';

const group = (kids = [], index = 3) => ({
    childrenRenderablesToUpdate: { list: [null, null, null, null], index },
    structureDidChange: false,
    renderGroupChildren: kids,
});

describe('repairRenderGroups', () => {
    it('zeroes the stale update index of every group below the root and asks for a rebuild', () => {
        const leaf = group();
        const mid = group([leaf]);
        const root = group([mid, group()]);
        const stage = { renderGroup: root };
        expect(repairRenderGroups(stage)).toBe(4);
        for (const g of [root, mid, leaf]) {
            expect(g.childrenRenderablesToUpdate.index).toBe(0);
            expect(g.structureDidChange).toBe(true);
        }
    });

    it('clears references that are still in the list', () => {
        const g = group();
        g.childrenRenderablesToUpdate.list = [{ a: 1 }, { b: 2 }, null, null];
        repairRenderGroups({ renderGroup: g });
        expect(g.childrenRenderablesToUpdate.list.every((x) => x === null)).toBe(true);
    });

    it('does nothing for a container that is not a render group, and survives destroyed groups', () => {
        expect(repairRenderGroups({ renderGroup: null })).toBe(0);
        expect(repairRenderGroups(null)).toBe(0);
        const dead = { childrenRenderablesToUpdate: null, structureDidChange: false, renderGroupChildren: null };
        expect(repairRenderGroups({ renderGroup: dead })).toBe(1);
        expect(dead.structureDidChange).toBe(true);
    });
});
