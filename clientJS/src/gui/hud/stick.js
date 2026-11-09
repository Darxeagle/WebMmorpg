// Stick: the on-screen joystick as a gui widget (port of ui/stick.js, same contract). A fixed base (200 x 200 UI px hit area, 180 px disc, dead zone
// 15 %); ONE pointer owns it from press to release (the gui pointer router keeps delivering that pointer's moves wherever the finger is, so a thumb that
// slides off the base is still followed), a second finger is refused (swallowed), the mouse drives it with the left button.
//
//   const stick = new Stick({ controls: state.controls, anchor... });   gui.layers.hud.add(stick)
//   stick.events.on('change', ({ active, dx, dy }) => ...)    screen space (+y down), length 0..1, zero inside the dead zone and when released
//   stick.cancel()                      lets go at once (a window opened, the page lost focus)
//   stick.ignorePressesThisFrame()      refuses presses until the next gui update (the tap that closed a window must not steer with the stick under it)
//   stick.isHeld()  stick.value()       current state
// Only visible in the joystick scheme: `controls.isJoystick()` + the 'scheme_changed' event (pass no `controls` to keep it always shown). Hiding it lets go.
// Position: bottom-left of the safe rect by default (anchor 'bottom-left', to 'safe', 12 UI px in).
// Drawing: two cached textures (base disc, knob) made once per scale; a move only repositions the knob sprite. Idle 40 % opaque, held 90 % (like the DOM).

import { Emitter } from '../../core/emitter.js';
import { Sprite } from '../../render/pixiDeps.js';
import { rgbToCss } from '../../core/color.js';
import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';
import { palette, metrics } from '../core/theme.js';
import { StickGesture } from '../../logic/stickGesture.js';
import { createCanvasPainter } from '../keyboard/canvasPainter.js';

export const HIT_SIZE = 200;
export const BASE_RADIUS = 90;
export const KNOB_RADIUS = 34;
export const DEAD_ZONE = 0.15;
const IDLE_ALPHA = 0.4;
const HELD_ALPHA = 0.9;

function paintBase(g, res) {
    const d = BASE_RADIUS * 2;
    g.setTransform(res, 0, 0, res, 0, 0);
    g.clearRect(0, 0, d, d);
    g.beginPath();
    g.arc(BASE_RADIUS, BASE_RADIUS, BASE_RADIUS - 1.5, 0, Math.PI * 2);
    g.fillStyle = 'rgba(20,18,14,0.6)';
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = rgbToCss(palette.border);
    g.stroke();
}

function paintKnob(g, res) {
    const d = KNOB_RADIUS * 2;
    g.setTransform(res, 0, 0, res, 0, 0);
    g.clearRect(0, 0, d, d);
    g.beginPath();
    g.arc(KNOB_RADIUS, KNOB_RADIUS, KNOB_RADIUS - 0.5, 0, Math.PI * 2);
    g.fillStyle = '#1e1a10';
    g.fill();
    g.beginPath();
    g.arc(KNOB_RADIUS, KNOB_RADIUS, KNOB_RADIUS - 3, 0, Math.PI * 2);
    g.fillStyle = 'rgba(212,185,106,0.92)';
    g.fill();
}

export class Stick extends Widget {
    /**
     * @param {object} [o]
     * @param {{isJoystick: Function, on: Function}|null} [o.controls]  state.controls
     * @param {object|null} [o.painter]   texture provider (tests pass null)
     */
    constructor(o = {}) {
        super({ w: HIT_SIZE, h: HIT_SIZE, anchor: 'bottom-left', to: 'safe', dx: metrics.pad, dy: metrics.pad, ...o, interactive: true, name: 'Stick' });
        this.events = new Emitter();
        this.controls = o.controls || null;
        this._gesture = new StickGesture(BASE_RADIUS - KNOB_RADIUS, DEAD_ZONE);
        this._last = { active: false, dx: 0, dy: 0 };
        this._deaf = false;
        this._offControls = null;
        this._painter = o.painter === undefined ? createCanvasPainter() : o.painter;
        this.base = new Sprite();
        this.knob = new Sprite();
        this.knob.anchor.set(0.5, 0.5);
        this.node.addChild(this.base, this.knob);
        this._paintTextures();
        this._placeKnob();
        this.alpha = IDLE_ALPHA;
        if (this.controls) {
            this._offControls = this.controls.on('scheme_changed', () => this._sync());
            this._sync();
        }
    }

    isHeld() { return this._gesture.isActive(); }
    value() { return this._last; }

    cancel() {
        this._gesture.cancel();
        this._update();
    }

    ignorePressesThisFrame() {
        this._deaf = true;
        this.requestUpdate();
    }

    _sync() {
        const show = this.controls.isJoystick();
        if (!show) this.cancel();
        this.visible = show;
    }

    // ---- drawing ----------------------------------------------------------------------------------------------------------------------

    _paintTextures() {
        const p = this._painter;
        if (!p) return;
        const res = (ctx.resolution || 1) * (ctx.uiScale || 1);
        const key = `${res}`;
        this.base.texture = p.get(`base|${key}`, BASE_RADIUS * 2, BASE_RADIUS * 2, res, (g) => paintBase(g, res));
        this.knob.texture = p.get(`knob|${key}`, KNOB_RADIUS * 2, KNOB_RADIUS * 2, res, (g) => paintKnob(g, res));
        this.base.position.set(HIT_SIZE / 2 - BASE_RADIUS, HIT_SIZE / 2 - BASE_RADIUS);
        this.base.width = BASE_RADIUS * 2;
        this.base.height = BASE_RADIUS * 2;
        this.knob.width = KNOB_RADIUS * 2;
        this.knob.height = KNOB_RADIUS * 2;
    }

    _placeKnob() {
        const k = this._gesture.knobOffset();
        this.knob.position.set(HIT_SIZE / 2 + k.x, HIT_SIZE / 2 + k.y);
    }

    /** Re-reads the gesture: moves the knob, dims / lights the stick and emits 'change' when the output differs from the last one. */
    _update() {
        this._placeKnob();
        this.alpha = this._gesture.isActive() ? HELD_ALPHA : IDLE_ALPHA;
        const v = this._gesture.value();
        const next = { active: this._gesture.isActive(), dx: v.x, dy: v.y };
        const last = this._last;
        this._markDirty();
        if (next.active === last.active && next.dx === last.dx && next.dy === last.dy) return;
        this._last = next;
        this.events.emit('change', next);
    }

    onRescale() {
        if (this._painter) this._painter.clear();
        this._paintTextures();
    }

    // ---- pointer ----------------------------------------------------------------------------------------------------------------------

    onPointerDown(e) {
        if (e.type === 'mouse' && e.button !== 0) return true;
        if (this._deaf || !this._gesture.press(e.id, { x: e.lx - HIT_SIZE / 2, y: e.ly - HIT_SIZE / 2 })) return true; // swallowed, no steering
        this._update();
        return true;
    }

    onPointerMove(e) {
        if (this._gesture.drag(e.id, { x: e.lx - HIT_SIZE / 2, y: e.ly - HIT_SIZE / 2 })) this._update();
    }

    onPointerUp(e) {
        if (this._gesture.release(e.id)) this._update();
    }

    onPointerCancel(e) {
        if (this._gesture.release(e.id)) this._update();
    }

    onUpdate() {
        this._deaf = false;
        return false;
    }

    onDestroy() {
        if (this._offControls) this._offControls();
        this._offControls = null;
        this._gesture.cancel();
        if (this._painter) this._painter.clear();
    }
}
