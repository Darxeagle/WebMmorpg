// Shelf packer for the runtime atlas pages (NPC art, procedural halos). Pure geometry, no pixels.

export class ShelfPacker {
    /** @param {number} width @param {number} height @param {number} [pad] transparent gap kept around each rect (px) */
    constructor(width, height, pad = 2) {
        this.width = width;
        this.height = height;
        this.pad = pad;
        this._shelves = []; // {y, h, x}
        this._nextY = 0;
        this.used = 0;
    }

    /** Reserves a w x h rect; returns {x, y} or null when it does not fit. */
    add(w, h) {
        const pw = w + this.pad;
        const ph = h + this.pad;
        if (pw > this.width || ph > this.height) return null;
        let best = null;
        for (const s of this._shelves) {
            if (s.h >= ph && s.x + pw <= this.width && (!best || s.h < best.h)) best = s;
        }
        if (!best) {
            if (this._nextY + ph > this.height) return null;
            best = { y: this._nextY, h: ph, x: 0 };
            this._shelves.push(best);
            this._nextY += ph;
        }
        const pos = { x: best.x, y: best.y };
        best.x += pw;
        this.used += w * h;
        return pos;
    }

    get fill() { return this.used / (this.width * this.height); }
}
