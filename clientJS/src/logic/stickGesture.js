export const NO_POINTER = -100;

// The pointer state machine of an on-screen stick, without any DOM: ONE pointer owns the stick from press to release (a
// second finger is refused), every position is an offset `{x, y}` from the stick's centre, and the output is the offset
// clamped to a ring of `maxRadius` with the dead zone cut out and the rest rescaled to 0..1. Port of stick_gesture.gd.
export class StickGesture {
    constructor(maxRadius = 80, deadZone = 0.15) {
        /** Ring radius in px: an offset at or beyond it reads as full deflection. */
        this.maxRadius = maxRadius;
        /** Fraction of the radius that reads as "centred": inside it the output is zero. */
        this.deadZone = deadZone;
        this._pointer = NO_POINTER;
        this._offset = { x: 0, y: 0 };
    }

    isActive() {
        return this._pointer !== NO_POINTER;
    }

    /** The pointer that owns the stick, or NO_POINTER. */
    owner() {
        return this._pointer;
    }

    /** A pointer went down at `offset` from the centre. False (and nothing changes) when another already owns it. */
    press(pointerId, offset) {
        if (this._pointer !== NO_POINTER) return false;
        this._pointer = pointerId;
        this._offset = { x: offset.x, y: offset.y };
        return true;
    }

    /** The owner moved. False for any other pointer (its motion is none of our business). */
    drag(pointerId, offset) {
        if (pointerId !== this._pointer) return false;
        this._offset = { x: offset.x, y: offset.y };
        return true;
    }

    /** The owner let go. False for a pointer that does not own the stick: it must not end someone else's gesture. */
    release(pointerId) {
        if (pointerId !== this._pointer) return false;
        this.cancel();
        return true;
    }

    /** Drops the gesture whoever owns it (the widget hid, a window opened, the app lost focus). */
    cancel() {
        this._pointer = NO_POINTER;
        this._offset = { x: 0, y: 0 };
    }

    /** The thumb's offset from the centre, clamped to the ring: where the knob is drawn. */
    knobOffset() {
        if (!(this.maxRadius > 0)) return { x: 0, y: 0 };
        const len = Math.hypot(this._offset.x, this._offset.y);
        if (len <= this.maxRadius) return { x: this._offset.x, y: this._offset.y };
        const k = this.maxRadius / len;
        return { x: this._offset.x * k, y: this._offset.y * k };
    }

    /** The stick's output in screen space (+y down), length 0..1: zero inside the dead zone, then (len - dz) / (1 - dz). */
    value() {
        if (this._pointer === NO_POINTER || !(this.maxRadius > 0)) return { x: 0, y: 0 };
        const ux = this._offset.x / this.maxRadius;
        const uy = this._offset.y / this.maxRadius;
        const rawLen = Math.hypot(ux, uy);
        const length = Math.min(rawLen, 1);
        if (length <= this.deadZone) return { x: 0, y: 0 };
        const out = (length - this.deadZone) / (1 - this.deadZone);
        return { x: (ux / rawLen) * out, y: (uy / rawLen) * out };
    }
}

StickGesture.NO_POINTER = NO_POINTER;
