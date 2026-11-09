import { Emitter } from '../core/emitter.js';

// Merges every direction source of the joystick scheme into the one screen-space vector the stick controller reads: the
// on-screen stick (`setPad`) and WASD / arrow keys (`setKeys`). The pad wins whenever it is deflected, so a thumb on the
// glass is never fought by a stuck key. Screen space: +x right, +y DOWN, length 0..1. Vectors are `{x, y}`.
// Event: 'changed'(vector) - the effective vector changed (not emitted for a set that leaves it as it was). Port of
// move_input.gd.
export class MoveInput extends Emitter {
    constructor() {
        super();
        this._pad = { x: 0, y: 0 };
        this._keys = { x: 0, y: 0 };
        this._last = { x: 0, y: 0 };
    }

    /** -1 / 0 / +1 from two opposing keys: both held cancel out. */
    static keysAxis(negativePressed, positivePressed) {
        return Number(Boolean(positivePressed)) - Number(Boolean(negativePressed));
    }

    setPad(v) {
        const len = Math.hypot(v.x, v.y);
        const k = len > 1 ? 1 / len : 1;
        this._pad = { x: v.x * k, y: v.y * k };
        this._emitIfChanged();
    }

    /**
     * `x` / `y` are the key axes (keysAxis): screen right / down positive. A diagonal is normalised so it is not faster
     * than a straight line.
     */
    setKeys(x, y) {
        const sx = Math.sign(x) + 0;
        const sy = Math.sign(y) + 0;
        const len = Math.hypot(sx, sy);
        this._keys = len > 0 ? { x: sx / len + 0, y: sy / len + 0 } : { x: 0, y: 0 };
        this._emitIfChanged();
    }

    vector() {
        return this._pad.x * this._pad.x + this._pad.y * this._pad.y > 0 ? this._pad : this._keys;
    }

    isActive() {
        const v = this.vector();
        return v.x * v.x + v.y * v.y > 0;
    }

    /** Forgets every source (scheme switch, map change, focus loss, a closed session). */
    clear() {
        this._pad = { x: 0, y: 0 };
        this._keys = { x: 0, y: 0 };
        this._emitIfChanged();
    }

    _emitIfChanged() {
        const v = this.vector();
        if (Math.abs(v.x - this._last.x) > 1e-5 || Math.abs(v.y - this._last.y) > 1e-5) {
            this._last = { x: v.x, y: v.y };
            this.emit('changed', v);
        }
    }
}
