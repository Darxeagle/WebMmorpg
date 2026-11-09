import { describe, it, expect } from 'vitest';
import {
    planInventory, gridCellCount, PAPER_DOLL, REAL_SLOTS, GRID_COLS, GAP, TAB_H, DETAIL_H, FOOTER_H, SECTION_GAP, SB_RESERVE, MAX_ROWS, MIN_ROWS, MAX_CELL, MIN_CELL,
} from '../../src/logic/inventoryLayout.js';

describe('the paper doll', () => {
    it('is a 3 x 3 grid with exactly the server equipment slots as real cells', () => {
        expect(PAPER_DOLL).toHaveLength(3);
        expect(PAPER_DOLL.every((r) => r.length === 3)).toBe(true);
        expect([...REAL_SLOTS].sort()).toEqual(['Armor', 'Weapon']); // the server's EquipSlot enum has these two
        expect(PAPER_DOLL.flat().filter((s) => !s)).toHaveLength(7); // the rest is decoration
    });
});

describe('planInventory', () => {
    it('stacks everything in a portrait sheet: the grid is 6 cells across the width, rows fill the height', () => {
        const innerW = 328; // a 390 px phone: 360 UI px wide sheet minus the padding
        const p = planInventory({ innerW, availH: 650 });
        expect(p.cols).toBe(GRID_COLS);
        expect(p.cell).toBe(Math.floor((innerW - SB_RESERVE - (GRID_COLS - 1) * GAP) / GRID_COLS));
        expect(p.gridW + SB_RESERVE).toBeLessThanOrEqual(innerW); // the grid and its scrollbar fit the width
        expect(p.paperW).toBe(3 * p.cell + 2 * GAP);
        expect(p.statsW).toBe(innerW - p.paperW - SECTION_GAP); // the stats panel takes the rest beside the doll
        expect(p.height).toBeLessThanOrEqual(650);
        expect(p.height).toBe(p.paperH + TAB_H + p.gridH + DETAIL_H + FOOTER_H + 4 * SECTION_GAP);
    });

    it('never shows more than MAX_ROWS rows, however tall the window is', () => {
        const p = planInventory({ innerW: 442, availH: 3000 });
        expect(p.gridH).toBe(MAX_ROWS * p.cell + (MAX_ROWS - 1) * GAP);
    });

    it('shrinks the cells in a low window (a landscape strip) to keep three bag rows, down to MIN_CELL', () => {
        const roomy = planInventory({ innerW: 360, availH: 650 });
        const low = planInventory({ innerW: 360, availH: 400 });
        expect(low.cell).toBeLessThan(roomy.cell);
        expect(low.cell).toBeGreaterThanOrEqual(MIN_CELL);
        expect(low.gridH).toBeGreaterThanOrEqual(3 * low.cell + 2 * GAP);
        expect(low.height).toBeLessThanOrEqual(400);
    });

    it('keeps two rows at the smallest cell when nothing fits: the sheet then scrolls as a whole', () => {
        const p = planInventory({ innerW: 360, availH: 100 });
        expect(p.cell).toBe(MIN_CELL);
        expect(p.gridH).toBe(MIN_ROWS * MIN_CELL + (MIN_ROWS - 1) * GAP);
        expect(p.height).toBeGreaterThan(100);
    });

    it('keeps cells between MIN_CELL and MAX_CELL', () => {
        expect(planInventory({ innerW: 2000, availH: 3000 }).cell).toBe(MAX_CELL);
        expect(planInventory({ innerW: 120, availH: 3000 }).cell).toBe(MIN_CELL);
    });
});

describe('planInventory parts', () => {
    const inside = (r, w, h) => r.x >= 0 && r.y >= 0 && r.w >= 0 && r.h >= 0 && r.x + r.w <= w && r.y + r.h <= h;
    const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const cases = [
        ['a phone', 328, 650],
        ['a tall wide sheet', 442, 3000],
        ['a low landscape strip', 360, 270],
        ['the lowest window', 360, 100],
    ];

    it.each(cases)('every part lies inside innerW x height and no two overlap (%s)', (_name, innerW, availH) => {
        const p = planInventory({ innerW, availH });
        const names = Object.keys(p.parts);
        expect(names).toEqual(['doll', 'stats', 'tabs', 'grid', 'detail', 'footer']);
        for (const n of names) expect(inside(p.parts[n], innerW, p.height), `${n} ${JSON.stringify(p.parts[n])}`).toBe(true);
        for (let i = 0; i < names.length; i++) {
            for (let j = i + 1; j < names.length; j++) expect(overlap(p.parts[names[i]], p.parts[names[j]]), `${names[i]} x ${names[j]}`).toBe(false);
        }
    });

    it('the body height is the bottom of the last part', () => {
        for (const [, innerW, availH] of cases) {
            const p = planInventory({ innerW, availH });
            const bottom = Math.max(...Object.values(p.parts).map((r) => r.y + r.h));
            expect(bottom).toBe(p.height);
        }
    });

    it('doll and stats side by side on top, the rest in one full-width column', () => {
        const s = planInventory({ innerW: 328, availH: 650 });
        expect(s.parts.stats.x).toBe(s.parts.doll.w + SECTION_GAP);
        expect(s.parts.tabs).toMatchObject({ x: 0, w: 328, h: TAB_H });
        expect(s.parts.grid.w).toBe(s.gridW + SB_RESERVE);
        expect(s.parts.detail.h).toBe(DETAIL_H);
        expect(s.parts.footer.h).toBe(FOOTER_H);
    });
});

describe('gridCellCount', () => {
    it('draws whole rows: the empty cells of the viewport, or more rows when the bag needs them', () => {
        const cell = 50;
        const gridH = 4 * cell + 3 * GAP; // four rows
        expect(gridCellCount(0, gridH, cell)).toBe(24);
        expect(gridCellCount(11, gridH, cell)).toBe(24);
        expect(gridCellCount(25, gridH, cell)).toBe(30);
        expect(gridCellCount(60, gridH, cell)).toBe(60);
    });
});
