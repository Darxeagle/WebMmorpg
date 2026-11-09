/** Change of the finger distance (px) below which the pinch has not started to zoom yet. */
export const JITTER_PX = 12.0;

export const PinchState = Object.freeze({ IDLE: 0, ONE: 1, PINCHING: 2 });

// The two-finger pinch of the world (touch zoom), as pure maths: it is fed the touch presses, drags and releases that
// reached the world (pointer id + position `{x, y}`: a finger that went down on a HUD control never gets here) and answers
// "is this finger part of a pinch (or to be ignored)" and "by what factor has the pinch scaled". Port of pinch_tracker.gd.
//
// The rules:
//   - the first finger down is tracked alone (state ONE): an ordinary tap / swipe the caller handles as before;
//   - the second finger down starts the PINCH (state PINCHING): both fingers are now the gesture's, the caller cancels
//     the pending tap;
//   - a third finger (or any finger that lands while two are down) is IGNORED until it lifts: it never taps, swipes or zooms;
//   - lifting either finger ends the pinch; the finger still down is IGNORED until it lifts too, so a pinch never ends in
//     a tap or a swipe;
//   - the pinch scale is 1 until the fingers have moved apart / together by more than JITTER_PX (a steady two-finger hold
//     does not zoom), then current finger distance / distance at the start, continuously.
export class PinchTracker {
    constructor() {
        this._fingers = new Map(); // tracked pointer id -> position (at most two)
        this._ignored = new Set(); // pointer ids that are down and none of the gesture's business
        this._startDistance = 0;
        this._engaged = false;
        this._scale = 1;
    }

    state() {
        if (this._fingers.size >= 2) return PinchState.PINCHING;
        return this._fingers.size === 1 ? PinchState.ONE : PinchState.IDLE;
    }

    isPinching() {
        return this._fingers.size >= 2;
    }

    /** True for a finger the caller must not treat as a tap or a swipe: part of the pinch, a third finger, or the one left over. */
    isIgnored(index) {
        return this._ignored.has(index) || (this.isPinching() && this._fingers.has(index));
    }

    /** The pinch's factor on the zoom it started with: 1 until the fingers moved more than JITTER_PX. */
    scale() {
        return this._scale;
    }

    /** A finger went down at `position`. Returns true when this press started the pinch (the second finger). */
    press(index, position) {
        if (this._fingers.has(index) || this._ignored.has(index)) return false; // a repeated press of a finger already known
        if (this._fingers.size >= 2) {
            this._ignored.add(index);
            return false;
        }
        this._fingers.set(index, { x: position.x, y: position.y });
        if (this._fingers.size === 2) {
            this._startDistance = this._distance();
            this._engaged = false;
            this._scale = 1;
            return true;
        }
        return false;
    }

    /** A finger moved to `position`. Returns true while it is one of the two fingers of a pinch (the scale may have changed). */
    drag(index, position) {
        if (!this._fingers.has(index)) return false;
        this._fingers.set(index, { x: position.x, y: position.y });
        if (!this.isPinching()) return false;
        const distance = this._distance();
        if (!this._engaged && Math.abs(distance - this._startDistance) > JITTER_PX) this._engaged = true;
        if (this._engaged) this._scale = distance / Math.max(this._startDistance, 1);
        return true;
    }

    /** A finger lifted. Returns true when the caller must not treat the lift as a tap (the finger was in a pinch or ignored). */
    release(index) {
        if (this._ignored.has(index)) {
            this._ignored.delete(index);
            return true;
        }
        if (!this._fingers.has(index)) return false;
        const wasPinching = this.isPinching();
        this._fingers.delete(index);
        if (wasPinching) {
            for (const left of this._fingers.keys()) this._ignored.add(left); // the other finger of the pair is nobody's tap
            this._fingers.clear();
            this._scale = 1;
            this._engaged = false;
        }
        return wasPinching;
    }

    /** Forgets every finger (the world was hidden, the app lost focus, the look changed). */
    reset() {
        this._fingers.clear();
        this._ignored.clear();
        this._scale = 1;
        this._engaged = false;
    }

    _distance() {
        const [a, b] = [...this._fingers.values()];
        return Math.hypot(a.x - b.x, a.y - b.y);
    }
}

PinchTracker.State = PinchState;
PinchTracker.JITTER_PX = JITTER_PX;
