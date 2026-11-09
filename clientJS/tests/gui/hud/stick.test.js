import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Emitter } from '../../../src/core/emitter.js';
import { Stick, HIT_SIZE, BASE_RADIUS, KNOB_RADIUS, DEAD_ZONE } from '../../../src/gui/hud/stick.js';
import { makeGuiEnv } from '../keyboard/env.js';

let env;
let gui;
let stick;
let log;
let joystick;
let controls;

class Controls extends Emitter {
    isJoystick() { return joystick; }
}

/** Root-space centre of the stick. */
const centre = () => {
    const g = stick.globalPos({ x: 0, y: 0 });
    return { x: g.x + HIT_SIZE / 2, y: g.y + HIT_SIZE / 2 };
};
const RING = BASE_RADIUS - KNOB_RADIUS;

beforeEach(() => {
    env = makeGuiEnv({ w: 800, h: 700 });
    gui = env.gui;
    joystick = true;
    controls = new Controls();
    stick = new Stick({ controls, painter: null });
    gui.layers.hud.add(stick);
    gui.layout();
    log = [];
    stick.events.on('change', (v) => log.push(v));
});
afterEach(() => env.dispose());

describe('geometry', () => {
    it('is a 200 x 200 hit area in the bottom-left of the safe rect', () => {
        expect(stick.w).toBe(200);
        expect(stick.h).toBe(200);
        expect(stick.x).toBe(12);
        expect(stick.y + stick.h).toBe(700 - 12);
    });
});

describe('output contract {active, dx, dy}', () => {
    it('a press in the dead zone is active with zero output; a drag gives the rescaled vector', () => {
        const c = centre();
        env.pointer.down(1, c.x + 3, c.y);
        expect(log).toEqual([{ active: true, dx: 0, dy: 0 }]);
        expect(stick.isHeld()).toBe(true);
        env.pointer.move(1, c.x + RING, c.y);
        expect(log[1]).toEqual({ active: true, dx: 1, dy: 0 });
        env.pointer.move(1, c.x, c.y + RING / 2);
        const v = log[2];
        expect(v.dx).toBeCloseTo(0, 6);
        expect(v.dy).toBeCloseTo((0.5 - DEAD_ZONE) / (1 - DEAD_ZONE), 6);
        env.pointer.up(1, c.x, c.y);
        expect(log[log.length - 1]).toEqual({ active: false, dx: 0, dy: 0 });
        expect(stick.isHeld()).toBe(false);
    });

    it('+y is down on the screen, like the DOM stick', () => {
        const c = centre();
        env.pointer.down(1, c.x, c.y + RING);
        expect(log[0].dy).toBeCloseTo(1, 6);
    });

    it('a thumb that slides off the base is still followed and clamps at 1', () => {
        const c = centre();
        env.pointer.down(1, c.x, c.y);
        env.pointer.move(1, c.x + 400, c.y - 300);
        const v = log[log.length - 1];
        expect(Math.hypot(v.dx, v.dy)).toBeCloseTo(1, 6);
        expect(v.dx).toBeCloseTo(0.8, 6);
        expect(v.dy).toBeCloseTo(-0.6, 6);
        // The knob stays on its ring.
        const k = stick.knob.position;
        expect(Math.hypot(k.x - 100, k.y - 100)).toBeCloseTo(RING, 6);
    });

    it('does not emit twice for an unchanged output', () => {
        const c = centre();
        env.pointer.down(1, c.x + 1, c.y);
        env.pointer.move(1, c.x + 2, c.y);
        env.pointer.move(1, c.x + 3, c.y);
        expect(log).toHaveLength(1); // all inside the dead zone
    });

    it('the knob follows the finger by position only and the stick brightens while held', () => {
        const c = centre();
        expect(stick.alpha).toBe(0.4);
        env.pointer.down(1, c.x + 10, c.y - 20);
        expect(stick.knob.position.x).toBe(110);
        expect(stick.knob.position.y).toBe(80);
        expect(stick.alpha).toBe(0.9);
        env.pointer.up(1, c.x, c.y);
        expect(stick.knob.position.x).toBe(100);
        expect(stick.alpha).toBe(0.4);
    });
});

describe('pointer ownership', () => {
    it('one pointer owns the stick; a second finger is swallowed and cannot steer or end it', () => {
        const c = centre();
        env.pointer.down(1, c.x + RING, c.y);
        const second = env.pointer.down(2, c.x - RING, c.y);
        expect(second.stopped).toBe(true); // refused, but the world does not get it either
        env.pointer.move(2, c.x, c.y + RING);
        env.pointer.up(2, c.x, c.y);
        expect(stick.isHeld()).toBe(true);
        expect(log).toEqual([{ active: true, dx: 1, dy: 0 }]);
        env.pointer.up(1, c.x, c.y);
        expect(stick.isHeld()).toBe(false);
    });

    it('works together with another finger elsewhere (stick + world pinch)', () => {
        const c = centre();
        env.pointer.down(1, c.x + RING, c.y);
        const world = env.pointer.down(2, 600, 100);
        expect(world.stopped).toBe(false);
        expect(stick.isHeld()).toBe(true);
    });

    it('the mouse drives it with the left button only', () => {
        const c = centre();
        env.pointer.down(1, c.x + RING, c.y, { pointerType: 'mouse', button: 2, buttons: 2 });
        expect(stick.isHeld()).toBe(false);
        env.pointer.down(1, c.x + RING, c.y, { pointerType: 'mouse', button: 0, buttons: 1 });
        expect(stick.isHeld()).toBe(true);
    });

    it('cancel() lets go at once', () => {
        const c = centre();
        env.pointer.down(1, c.x + RING, c.y);
        stick.cancel();
        expect(stick.isHeld()).toBe(false);
        expect(log[log.length - 1]).toEqual({ active: false, dx: 0, dy: 0 });
        env.pointer.move(1, c.x, c.y + RING);
        expect(stick.isHeld()).toBe(false);
    });

    it('a pointer cancel (window opened, focus lost) releases it', () => {
        const c = centre();
        env.pointer.down(1, c.x + RING, c.y);
        gui.pointers.cancelAll();
        expect(stick.isHeld()).toBe(false);
        expect(log[log.length - 1].active).toBe(false);
    });

    it('ignorePressesThisFrame refuses presses until the next gui update', () => {
        const c = centre();
        stick.ignorePressesThisFrame();
        const e = env.pointer.down(1, c.x + RING, c.y);
        expect(e.stopped).toBe(true);
        expect(stick.isHeld()).toBe(false);
        env.pointer.up(1, c.x, c.y);
        gui.tick(16);
        env.pointer.down(1, c.x + RING, c.y);
        expect(stick.isHeld()).toBe(true);
    });
});

describe('joystick scheme', () => {
    it('is hidden (and passes pointers to the world) outside the joystick scheme', () => {
        joystick = false;
        controls.emit('scheme_changed', 'mouse');
        gui.layout();
        expect(stick.visible).toBe(false);
        const c = centre();
        const e = env.pointer.down(1, c.x, c.y);
        expect(e.stopped).toBe(false);
    });

    it('starts hidden when the scheme is not joystick', () => {
        env.dispose();
        env = makeGuiEnv();
        gui = env.gui;
        joystick = false;
        const s = new Stick({ controls: new Controls(), painter: null });
        expect(s.visible).toBe(false);
    });

    it('switching the scheme while the stick is held lets go and reports it', () => {
        const c = centre();
        env.pointer.down(1, c.x + RING, c.y);
        joystick = false;
        controls.emit('scheme_changed', 'mouse');
        expect(stick.isHeld()).toBe(false);
        expect(log[log.length - 1]).toEqual({ active: false, dx: 0, dy: 0 });
        joystick = true;
        controls.emit('scheme_changed', 'joystick');
        expect(stick.visible).toBe(true);
    });

    it('works without a controls model (always shown)', () => {
        const s = new Stick({ painter: null });
        expect(s.visible).toBe(true);
    });

    it('destroy stops listening to the scheme', () => {
        stick.destroy();
        expect(() => controls.emit('scheme_changed', 'mouse')).not.toThrow();
    });
});
