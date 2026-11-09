// A uniform-grid spatial hash: "which of the things I stored lie near this place?" without looking at all of them. The dart-throwing samplers (scatter, the patch
// sites) and the exact region index of the clearance checks all need exactly this, each wrote its own bucket map with the same key arithmetic.
//
//   new SpatialHash(cell)                       cell edge in world units
//   addPoint(item, x, y)                        store an item at a position (one cell)
//   addBox(item, minX, minY, maxX, maxY)        store an item over every cell its bounding box touches (offered once per cell: dedupe by item if that matters)
//   some(minX, minY, maxX, maxY, fn)            offers the items of the cells the box touches to fn, row by row (y outer, x inner) and in insertion order inside a
//                                               cell; stops and returns true as soon as fn returns true, false when it never does
//   someAround(x, y, k, fn)                     the same for the (2k + 1)^2 cells around the cell of (x, y)
//
// The cells are looked up exactly, so a query finds every item whose cell it touches; the callers do their own exact test (distance, gap) on what it offers.

export class SpatialHash {
  /** @param {number} cell cell edge in world units (> 0) */
  constructor(cell) {
    this.cell = cell;
    /** @type {Map<number, any[]>} */
    this.cells = new Map();
  }

  /** The key of cell (c, r): collision free for any map the toolkit handles (|r| stays far below 100003). */
  _key(c, r) {
    return c * 100003 + r;
  }

  _put(c, r, item) {
    const key = this._key(c, r);
    const list = this.cells.get(key);
    if (list) list.push(item);
    else this.cells.set(key, [item]);
  }

  _scan(c0, c1, r0, r1, fn) {
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.cells.get(this._key(c, r));
        if (!list) continue;
        for (const item of list) if (fn(item)) return true;
      }
    }
    return false;
  }

  addPoint(item, x, y) {
    this._put(Math.floor(x / this.cell), Math.floor(y / this.cell), item);
  }

  addBox(item, minX, minY, maxX, maxY) {
    const s = this.cell;
    const c1 = Math.floor(maxX / s);
    const r1 = Math.floor(maxY / s);
    for (let r = Math.floor(minY / s); r <= r1; r++) for (let c = Math.floor(minX / s); c <= c1; c++) this._put(c, r, item);
  }

  some(minX, minY, maxX, maxY, fn) {
    const s = this.cell;
    return this._scan(Math.floor(minX / s), Math.floor(maxX / s), Math.floor(minY / s), Math.floor(maxY / s), fn);
  }

  someAround(x, y, k, fn) {
    const c = Math.floor(x / this.cell);
    const r = Math.floor(y / this.cell);
    return this._scan(c - k, c + k, r - k, r + k, fn);
  }
}
