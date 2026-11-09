// Scroll physics for the gui's ScrollView: a clamped offset, drag with velocity tracking, momentum with friction. Pure numbers (no widgets, no
// time source): the caller feeds deltas and elapsed milliseconds, so it is unit-tested in node.
//
//   offset      how far the content is scrolled (0 .. max), UI px; the content is drawn at y = -offset
//   max         contentHeight - viewHeight (0 when everything fits)
//   velocity    px per ms, > 0 = scrolling towards the end; momentum (after release) decays by FRICTION per 16.7 ms
// Methods return true when the offset changed.

export const FRICTION = 0.94; // velocity kept per 16.7 ms frame
export const MIN_VELOCITY = 0.02; // px / ms below which momentum stops
const SMOOTH = 0.35; // weight of the newest velocity sample

export class ScrollState {
    constructor() {
        this.offset = 0;
        this.max = 0;
        this.velocity = 0;
        this.dragging = false;
    }

    /** Sets the scrollable range (content - view) and re-clamps. */
    setMax(max) {
        this.max = Math.max(0, max);
        return this._clamp();
    }

    _clamp() {
        const o = Math.min(this.max, Math.max(0, this.offset));
        const changed = o !== this.offset;
        this.offset = o;
        return changed;
    }

    /** Jumps to `o` (clamped) and stops any momentum. */
    scrollTo(o) {
        const before = this.offset;
        this.offset = o;
        this._clamp();
        this.velocity = 0;
        return this.offset !== before;
    }

    scrollBy(d) {
        return this.scrollTo(this.offset + d);
    }

    beginDrag() {
        this.dragging = true;
        this.velocity = 0;
    }

    /** The finger moved the content by `delta` offset px (positive = towards the end) over `dtMs`. */
    drag(delta, dtMs) {
        const before = this.offset;
        this.offset += delta;
        this._clamp();
        if (dtMs > 0) {
            const v = delta / dtMs;
            this.velocity = this.velocity === 0 ? v : this.velocity * (1 - SMOOTH) + v * SMOOTH;
        }
        if (this.offset === 0 || this.offset === this.max) this.velocity = 0;
        return this.offset !== before;
    }

    /** The finger lifted: keeps the velocity as momentum when it is worth it. `idleMs` = time since the last move (a held finger kills it). */
    release(idleMs = 0) {
        this.dragging = false;
        if (idleMs > 80 || Math.abs(this.velocity) < MIN_VELOCITY) this.velocity = 0;
    }

    /** Whether momentum still moves the content. */
    get moving() {
        return !this.dragging && this.velocity !== 0;
    }

    /** One frame of momentum. Returns true while it still moves (the offset changed). */
    step(dtMs) {
        if (this.dragging || this.velocity === 0) return false;
        const before = this.offset;
        this.offset += this.velocity * dtMs;
        this._clamp();
        this.velocity *= Math.pow(FRICTION, dtMs / 16.7);
        if (Math.abs(this.velocity) < MIN_VELOCITY || this.offset === 0 || this.offset === this.max) this.velocity = 0;
        return this.offset !== before;
    }
}
