import { describe, it, expect } from 'vitest';
import { WorldInputCore, wheelSteps } from '../../src/world/worldInput.js';

function setup({ joystick = true, aiming = false } = {}) {
    const calls = [];
    const controllers = {
        click: {
            handleClickOn: (...a) => calls.push(['click', ...a]),
            handleTapOn: (...a) => calls.push(['tap', ...a]),
        },
        hotbar: {
            isAiming: () => aiming,
            updateAim: (p) => calls.push(['aim', p.x, p.y]),
            cancelAim: () => calls.push(['cancel']),
            templateForKey: (code) => (code === 'Digit1' ? 1 : 0),
            press: (id, force) => calls.push(['press', id, force]),
        },
        itemUse: { useFirstUsable: () => calls.push(['use']) },
    };
    const camera = {
        zoom: 1,
        setUserZoom(z) { this.zoom = z; calls.push(['zoom', z]); },
        zoomBySteps: (s) => calls.push(['steps', s]),
        resetZoom: () => calls.push(['reset']),
    };
    const core = new WorldInputCore({
        controllers: () => controllers,
        controls: { isJoystick: () => joystick },
        camera,
        pick: (x, y) => ({ hit: x < 100 ? { kind: 'npc', id: -5 } : null, ground: { x: x * 2, y: y * 2 } }),
        groundAt: (x, y) => ({ x: x * 2, y: y * 2 }),
    });
    return { core, calls, camera };
}

const touch = (id, x, y) => ({ pointerId: id, pointerType: 'touch', button: 0, x, y });
const mouse = (button, x, y, extra = {}) => ({ pointerId: 1, pointerType: 'mouse', button, x, y, ...extra });

describe('mouse', () => {
    it('left click selects, right click acts, Ctrl or Shift forces', () => {
        const { core, calls } = setup();
        core.pointerDown(mouse(0, 50, 60));
        core.pointerDown(mouse(2, 200, 60, { shiftKey: true }));
        expect(calls[0]).toEqual(['click', 'left', { kind: 'npc', id: -5 }, { x: 100, y: 120 }, false]);
        expect(calls[1]).toEqual(['click', 'right', null, { x: 400, y: 120 }, true]);
    });

    it('middle click resets the zoom and the wheel zooms 1 step per notch (up = closer)', () => {
        const { core, calls } = setup();
        core.pointerDown(mouse(1, 5, 5));
        core.wheel(-100);
        core.wheel(100);
        expect(calls).toEqual([['reset'], ['steps', 1], ['steps', -1]]);
        expect(wheelSteps(-100)).toBe(1);
        expect(wheelSteps(-30)).toBeCloseTo(0.3);
        expect(wheelSteps(-10000)).toBe(3);
        expect(wheelSteps(-3, 1)).toBe(1);
    });

    it('moving the cursor drags the aim reticle only while a ground skill is armed', () => {
        const idle = setup();
        idle.core.pointerMove(mouse(0, 10, 10));
        expect(idle.calls).toEqual([]);
        const armed = setup({ aiming: true });
        armed.core.pointerMove(mouse(0, 10, 10));
        expect(armed.calls).toEqual([['aim', 20, 20]]);
    });
});

describe('touch', () => {
    it('a tap fires on release at the lift point, even after drifting', () => {
        const { core, calls } = setup();
        core.pointerDown(touch(1, 50, 50));
        core.pointerMove(touch(1, 300, 300));
        expect(calls).toEqual([]);
        core.pointerUp(touch(1, 300, 300));
        expect(calls).toEqual([['tap', null, { x: 600, y: 600 }, false]]);
    });

    it('in the mouse scheme a tap is a left click', () => {
        const { core, calls } = setup({ joystick: false });
        core.pointerDown(touch(1, 50, 50));
        core.pointerUp(touch(1, 50, 50));
        expect(calls[0].slice(0, 2)).toEqual(['click', 'left']);
    });

    it('the second finger starts a pinch, cancels the first tap and zooms; the leftover finger never taps', () => {
        const { core, calls, camera } = setup();
        core.pointerDown(touch(1, 100, 200));
        core.pointerDown(touch(2, 200, 200)); // distance 100
        core.pointerMove(touch(2, 300, 200)); // distance 200 -> scale 2
        expect(calls).toEqual([['zoom', 2]]);
        expect(camera.zoom).toBe(2);
        core.pointerUp(touch(2, 300, 200));
        core.pointerUp(touch(1, 100, 200));
        expect(calls.filter((c) => c[0] === 'tap' || c[0] === 'click')).toEqual([]);
        // A fresh tap works again afterwards.
        core.pointerDown(touch(3, 10, 10));
        core.pointerUp(touch(3, 10, 10));
        expect(calls.filter((c) => c[0] === 'tap')).toHaveLength(1);
    });

    it('a pinch under the jitter distance does not zoom, and a third finger is ignored', () => {
        const { core, calls } = setup();
        core.pointerDown(touch(1, 100, 200));
        core.pointerDown(touch(2, 200, 200));
        core.pointerMove(touch(2, 205, 200));
        core.pointerDown(touch(3, 50, 50));
        core.pointerUp(touch(3, 50, 50));
        expect(calls.filter((c) => c[0] !== 'zoom' || c[1] !== 1)).toEqual([]); // the zoom stays at its start value
    });

    it('a cancelled touch never taps', () => {
        const { core, calls } = setup();
        core.pointerDown(touch(1, 50, 50));
        core.pointerCancel(touch(1, 50, 50));
        core.pointerUp(touch(1, 50, 50));
        expect(calls).toEqual([]);
    });

    it('the aim reticle follows the finger', () => {
        const { core, calls } = setup({ aiming: true });
        core.pointerDown(touch(1, 10, 10));
        core.pointerMove(touch(1, 20, 20));
        expect(calls).toEqual([['aim', 20, 20], ['aim', 40, 40]]);
    });
});

describe('keys', () => {
    it('Escape cancels an armed aim, Home resets the zoom, a digit presses the hotbar slot (not on repeat)', () => {
        const armed = setup({ aiming: true });
        expect(armed.core.keyDown({ code: 'Escape' })).toBe(true);
        expect(armed.calls).toEqual([['cancel']]);
        const idle = setup();
        expect(idle.core.keyDown({ code: 'Escape' })).toBe(false);
        idle.core.keyDown({ code: 'Home' });
        idle.core.keyDown({ code: 'Digit1', shiftKey: true });
        idle.core.keyDown({ code: 'Digit1', repeat: true });
        expect(idle.calls).toEqual([['reset'], ['press', 1, true]]);
    });
});

describe('quick use key', () => {
    it('Q uses the first usable item, once per press (not on key repeat), and the key is handled', () => {
        const { core, calls } = setup();
        expect(core.keyDown({ code: 'KeyQ' })).toBe(true);
        expect(core.keyDown({ code: 'KeyQ', repeat: true })).toBe(true);
        expect(calls).toEqual([['use']]);
    });

    it('Q is left alone when there is no item-use controller', () => {
        const core = new WorldInputCore({
            controllers: () => ({ hotbar: { isAiming: () => false, templateForKey: () => 0, press() {} } }),
            camera: { zoom: 1, setUserZoom() {}, zoomBySteps() {}, resetZoom() {} },
            pick: () => ({ hit: null, ground: { x: 0, y: 0 } }),
            groundAt: () => ({ x: 0, y: 0 }),
        });
        expect(core.keyDown({ code: 'KeyQ' })).toBe(false);
    });
});

describe('without controllers', () => {
    it('does nothing and does not throw', () => {
        const core = new WorldInputCore({
            controllers: () => null,
            camera: { zoom: 1, setUserZoom() {}, zoomBySteps() {}, resetZoom() {} },
            pick: () => ({ hit: null, ground: { x: 0, y: 0 } }),
            groundAt: () => ({ x: 0, y: 0 }),
        });
        core.pointerDown({ pointerType: 'mouse', button: 0, x: 1, y: 1 });
        core.pointerDown({ pointerId: 1, pointerType: 'touch', button: 0, x: 1, y: 1 });
        core.pointerUp({ pointerId: 1, pointerType: 'touch', button: 0, x: 1, y: 1 });
        expect(core.keyDown({ code: 'Digit1' })).toBe(false);
    });
});
