// The inventory window's geometry as pure numbers (no widgets): the Lineage-2-like layout adapted to our data. Reference: a title bar, the equipment
// "paper doll" on top, one "Item" tab strip, a bag grid of square cells 6 across, a footer with the gold row.
//
//   planInventory({ innerW, availH }) -> { cell, gap, cols, gridH, height, paperW, paperH, gridW, statsW, parts }
//     parts   { doll, stats, tabs, grid, detail, footer }: the rectangle {x, y, w, h} of each part inside the body (innerW x height). The ONLY place the
//             vertical order lives: the window builds each part into its rectangle and sums nothing itself.
//     ONE vertical column in every window shape (there is no landscape arrangement): paper doll + stats on top, tab strip, bag grid, detail bar, footer.
//     A low window shrinks the cells (down to MIN_CELL) to keep MIN_STACK_ROWS bag rows; if even that does not fit, `height` > `availH` and the sheet scrolls.
//
// What the server has decides what is drawn (docs of the design: .claude/design/vertical-ui/DECISIONS.md): the equipment model has exactly two
// slots, Weapon and Armor, so only those two paper-doll cells are real; the other cells of the 3 x 3 doll are decorative, dimmed and inert (they
// keep the Lineage silhouette and are where a new server slot will go: flip one entry of PAPER_DOLL to a slot name). There is no weight, no bag
// capacity and no discard on the server, so the footer shows the gold only and the tab strip the number of stacks.

export const GRID_COLS = 6;
export const GAP = 4;
export const PAPER_COLS = 3;
export const PAPER_ROWS = 3;
/** Fixed heights (UI px) of the strips between the doll and the footer. */
export const TAB_H = 26;
export const DETAIL_H = 64;
export const FOOTER_H = 40;
export const SECTION_GAP = 6;
export const MAX_CELL = 64;
export const MIN_CELL = 36;
export const MAX_ROWS = 6;
/** Rows the cells shrink to keep, and the fewest ever shown (below that the sheet scrolls as a whole). */
export const MIN_STACK_ROWS = 3;
export const MIN_ROWS = 2;
/** Room kept at the grid's right edge for its scrollbar (ScrollView SCROLLBAR_W + a gap). */
export const SB_RESERVE = 8;

/**
 * The 3 x 3 paper doll, row by row: a server EquipSlot name (a real cell: shows the equipped item, tap selects it) or null (decorative cell).
 * Weapon on the left hand and Armor on the chest, as in the Lineage layout.
 */
export const PAPER_DOLL = Object.freeze([
    [null, null, null],
    ['Weapon', 'Armor', null],
    [null, null, null],
]);

/** The server slots that have a real paper-doll cell. */
export const REAL_SLOTS = Object.freeze(PAPER_DOLL.flat().filter(Boolean));

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Height of the three-row doll for a cell size. */
export const paperHeight = (cell, gap = GAP) => PAPER_ROWS * cell + (PAPER_ROWS - 1) * gap;
export const paperWidth = (cell, gap = GAP) => PAPER_COLS * cell + (PAPER_COLS - 1) * gap;
const rowsHeight = (rows, cell, gap = GAP) => rows * cell + (rows - 1) * gap;

/**
 * Sizes the one column. `innerW` x `availH` is the room inside the window (UI px). The grid viewport is as tall as the room allows (between MIN_ROWS and
 * MAX_ROWS rows; a partial last row shows that the bag scrolls), so a tall sheet shows a big bag and a low window a small one. The cell size follows the
 * width (6 across), and shrinks in a low window. `gridW` is the cells only; the grid viewport is gridW + SB_RESERVE wide (the scrollbar).
 */
export function planInventory({ innerW, availH }) {
    const g = GAP;
    const fixedFor = (c) => columnBottom(column(0, innerW, paperHeight(c) + SECTION_GAP, 0, 0)); // everything but the grid's own height
    const rowsFit = (c) => Math.floor((availH - fixedFor(c) + g) / (c + g));
    let cell = clamp(Math.floor((innerW - SB_RESERVE - (GRID_COLS - 1) * g) / GRID_COLS), MIN_CELL, MAX_CELL);
    while (cell > MIN_CELL && rowsFit(cell) < MIN_STACK_ROWS) cell--; // a low sheet (a landscape window) gets smaller cells
    const fixed = fixedFor(cell);
    const gridH = clamp(availH - fixed, rowsHeight(MIN_ROWS, cell), rowsHeight(MAX_ROWS, cell));
    const paperW = paperWidth(cell);
    const paperH = paperHeight(cell);
    const gridW = GRID_COLS * cell + (GRID_COLS - 1) * g;
    const statsW = Math.max(0, innerW - paperW - SECTION_GAP);
    const parts = column(0, innerW, paperH + SECTION_GAP, gridW, gridH);
    parts.doll = { x: 0, y: 0, w: paperW, h: paperH };
    parts.stats = { x: paperW + SECTION_GAP, y: 0, w: statsW, h: paperH };
    return { cell, gap: g, cols: GRID_COLS, gridH, height: fixed + gridH, paperW, paperH, gridW, statsW, parts: orderParts(parts) };
}

/** The tab strip, grid, detail bar and footer stacked from `y` in a column at `x` that is `w` wide (the same order in both modes). */
function column(x, w, y, gridW, gridH) {
    const tabs = { x, y, w, h: TAB_H };
    const grid = { x, y: tabs.y + TAB_H + SECTION_GAP, w: gridW + SB_RESERVE, h: gridH };
    const detail = { x, y: grid.y + gridH + SECTION_GAP, w, h: DETAIL_H };
    const footer = { x, y: detail.y + DETAIL_H + SECTION_GAP, w, h: FOOTER_H };
    return { tabs, grid, detail, footer };
}

/** The bottom edge of a column made by column(). */
const columnBottom = (col) => col.footer.y + col.footer.h;

/** The parts in the order the window adds them (the paint order). */
function orderParts({ doll, stats, tabs, grid, detail, footer }) {
    return { doll, stats, tabs, grid, detail, footer };
}

/** How many cells the grid draws: every item plus empty cells up to a full viewport (a bag that needs more rows gets them, in whole rows). */
export function gridCellCount(itemCount, gridH, cell, gap = GAP, cols = GRID_COLS) {
    const visibleRows = Math.ceil((gridH + gap) / (cell + gap));
    return Math.max(visibleRows, Math.ceil(itemCount / cols)) * cols;
}
