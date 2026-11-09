import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Widget } from '../../src/gui/core/widget.js';
import { createPointers } from '../../src/gui/core/pointers.js';
import { makeEnv, makeHost } from './helpers.js';

let env;
let host;
let root;
let router;
let world; // events the "world input" (a bubble listener on the same host) received

class Probe extends Widget {
    constructor(o) {
        super({ interactive: true, ...o });
        this.log = [];
        this.takes = o.takes !== false;
    }

    onPointerDown(e) { this.log.push(`down:${e.id}`); return this.takes ? true : false; }
    onPointerMove(e) { this.log.push(`move:${e.id}:${Math.round(e.x)},${Math.round(e.y)}`); }
    onPointerUp(e) { this.log.push(`up:${e.id}`); }
    onPointerCancel(e) { this.log.push(`cancel:${e.id}`); }
    onTap(e) { this.log.push(`tap:${e.id}`); }
    onEnter() { this.log.push('enter'); }
    onLeave() { this.log.push('leave'); }
}

beforeEach(() => {
    env = makeEnv();
    host = makeHost();
    root = new Widget({ w: 800, h: 600 });
    root._setAttached(true);
    world = [];
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) host.addEventListener(t, (e) => world.push(`${t}:${e.pointerId}`), false);
    router = createPointers({ host, root: () => root, scale: () => 1, win: null, doc: null, clock: () => 123 });
});
afterEach(() => { router.dispose(); env.dispose(); });

const down = (id, x, y, extra) => host.fire('pointerdown', { pointerId: id, clientX: x, clientY: y, ...extra });
const move = (id, x, y, extra) => host.fire('pointermove', { pointerId: id, clientX: x, clientY: y, ...extra });
const up = (id, x, y, extra) => host.fire('pointerup', { pointerId: id, clientX: x, clientY: y, buttons: 0, ...extra });

describe('ownership', () => {
    it('a taken pointer is stopped and never reaches the world', () => {
        const a = new Probe({ x: 10, y: 10, w: 50, h: 50 });
        root.add(a);
        const e = down(1, 20, 20);
        expect(e.stopped).toBe(true);
        expect(e.prevented).toBe(true);
        expect(world).toEqual([]);
        expect(host.captured).toEqual([1]);
        move(1, 22, 22);
        up(1, 22, 22);
        expect(world).toEqual([]);
        expect(a.log).toEqual(['down:1', 'move:1:22,22', 'up:1', 'tap:1']);
        expect(host.captured).toEqual([]);
    });

    it('a pointer nobody takes continues untouched to the world', () => {
        const a = new Probe({ x: 10, y: 10, w: 50, h: 50 });
        root.add(a);
        const e = down(1, 300, 300);
        expect(e.stopped).toBe(false);
        expect(world).toEqual(['pointerdown:1']);
        move(1, 301, 301);
        up(1, 301, 301);
        expect(world).toEqual(['pointerdown:1', 'pointermove:1', 'pointerup:1']);
        expect(a.log).toEqual([]);
    });

    it('a pointer that started on the world stays the world\'s over a widget', () => {
        const a = new Probe({ x: 100, y: 100, w: 50, h: 50 });
        root.add(a);
        down(1, 300, 300);
        const m = move(1, 110, 110);
        expect(m.stopped).toBe(false);
        up(1, 110, 110);
        expect(a.log).toEqual([]);
        expect(world).toEqual(['pointerdown:1', 'pointermove:1', 'pointerup:1']);
    });

    it('a pointer that started on a widget stays the widget\'s when it leaves it', () => {
        const a = new Probe({ x: 10, y: 10, w: 50, h: 50 });
        root.add(a);
        down(1, 20, 20);
        const m = move(1, 500, 500);
        expect(m.stopped).toBe(true);
        up(1, 500, 500);
        expect(a.log).toEqual(['down:1', 'move:1:500,500', 'up:1']); // lifted outside, strayed: no tap
        expect(world).toEqual([]);
    });

    it('two pointers are owned independently (stick + hotbar + world pinch)', () => {
        const stick = new Probe({ x: 0, y: 400, w: 200, h: 200 });
        const slot = new Probe({ x: 600, y: 500, w: 44, h: 44 });
        root.add(stick, slot);
        down(1, 50, 450);
        down(2, 610, 510);
        const w3 = down(3, 400, 100); // a third finger on the world
        expect(w3.stopped).toBe(false);
        move(1, 60, 460);
        move(2, 612, 512);
        move(3, 405, 105);
        up(2, 612, 512);
        move(1, 70, 470);
        up(1, 70, 470);
        up(3, 405, 105);
        expect(stick.log.filter((l) => l.startsWith('move'))).toEqual(['move:1:60,460', 'move:1:70,470']);
        expect(slot.log).toEqual(['down:2', 'move:2:612,512', 'up:2', 'tap:2']);
        expect(world).toEqual(['pointerdown:3', 'pointermove:3', 'pointerup:3']);
        expect(router.count()).toBe(0);
    });

    it('a widget that declines passes the pointer to its interactive ancestor, then to the world', () => {
        const panel = new Probe({ x: 0, y: 0, w: 200, h: 200 });
        const child = new Probe({ x: 10, y: 10, w: 50, h: 50, takes: false });
        panel.add(child);
        root.add(panel);
        down(1, 20, 20);
        expect(child.log).toEqual(['down:1']);
        expect(panel.log).toEqual(['down:1']);
        expect(router.owned(1)).toBe(panel);
        up(1, 20, 20);
        panel.takes = false;
        const e = down(2, 20, 20);
        expect(e.stopped).toBe(false);
    });

    it('cancel and a widget removed mid-gesture cancel the pointer', () => {
        const a = new Probe({ x: 0, y: 0, w: 50, h: 50 });
        const b = new Probe({ x: 100, y: 0, w: 50, h: 50 });
        root.add(a, b);
        down(1, 10, 10);
        down(2, 110, 10);
        host.fire('pointercancel', { pointerId: 1 });
        root.remove(b);
        move(2, 120, 20);
        expect(a.log).toEqual(['down:1', 'cancel:1']);
        expect(b.log).toEqual(['down:2', 'cancel:2']);
        expect(router.count()).toBe(0);
    });

    it('cancelAll cancels every owned pointer', () => {
        const a = new Probe({ x: 0, y: 0, w: 50, h: 50 });
        root.add(a);
        down(1, 10, 10);
        router.cancelAll();
        expect(a.log).toEqual(['down:1', 'cancel:1']);
    });
});

describe('taps', () => {
    it('fires once, only when lifted inside and without straying', () => {
        const a = new Probe({ x: 10, y: 10, w: 50, h: 50 });
        root.add(a);
        down(1, 20, 20);
        up(1, 21, 21);
        down(2, 20, 20);
        up(2, 300, 300); // lifted outside
        down(3, 20, 20);
        move(3, 45, 45); // beyond the 10 px slop, then back
        up(3, 21, 21);
        expect(a.log.filter((l) => l.startsWith('tap'))).toEqual(['tap:1']);
    });

    it('the tap slop is in CSS px, so it is smaller in UI px at a big uiScale', () => {
        router.dispose();
        router = createPointers({ host, root: () => root, scale: () => 2, win: null, doc: null });
        const a = new Probe({ x: 0, y: 0, w: 200, h: 200 });
        root.add(a);
        down(1, 100, 100);
        move(1, 108, 100); // 8 CSS px = 4 UI px: still a tap
        up(1, 108, 100);
        down(2, 100, 100);
        move(2, 114, 100); // 14 CSS px: strayed
        up(2, 114, 100);
        expect(a.log.filter((l) => l.startsWith('tap'))).toEqual(['tap:1']);
    });

    it('converts client px to UI px through the host rect and the scale', () => {
        router.dispose();
        host = makeHost({ left: 10, top: 20, width: 800, height: 600 });
        router = createPointers({ host, root: () => root, scale: () => 2, win: null, doc: null });
        const a = new Probe({ x: 0, y: 0, w: 100, h: 100 });
        root.add(a);
        host.fire('pointerdown', { pointerId: 1, clientX: 110, clientY: 120 });
        expect(a.log).toEqual(['down:1']);
        host.fire('pointermove', { pointerId: 1, clientX: 110, clientY: 120 });
        expect(a.log[1]).toBe('move:1:50,50');
    });
});

describe('scroll steal', () => {
    it('a row can be pressed, and the list takes over when the pointer strays', () => {
        class List extends Probe {}
        const list = new List({ x: 0, y: 0, w: 200, h: 200 });
        list.scrollable = true;
        const row = new Probe({ x: 0, y: 0, w: 200, h: 40 });
        list.add(row);
        root.add(list);
        down(1, 50, 20);
        move(1, 50, 25); // inside the slop: still the row's
        move(1, 50, 60); // strayed: the list steals
        up(1, 50, 60);
        expect(row.log).toEqual(['down:1', 'move:1:50,25', 'cancel:1']);
        expect(list.log[0]).toBe('down:1');
        expect(list.log).toContain('move:1:50,60');
        expect(list.log).toContain('up:1');
        expect(list.log.some((l) => l.startsWith('tap'))).toBe(false);
        expect(row.log.some((l) => l.startsWith('tap'))).toBe(false);
    });
});

describe('hover and wheel', () => {
    it('a mouse without buttons hovers (enter / leave) and is not stopped', () => {
        const a = new Probe({ x: 10, y: 10, w: 50, h: 50 });
        root.add(a);
        const seen = [];
        router.dispose();
        router = createPointers({ host, root: () => root, scale: () => 1, win: null, doc: null, onHover: (t) => seen.push(t) });
        const e = move(1, 20, 20, { pointerType: 'mouse', buttons: 0 });
        expect(e.stopped).toBe(false);
        move(1, 300, 300, { pointerType: 'mouse', buttons: 0 });
        expect(a.log).toEqual(['enter', 'leave']);
        expect(seen).toEqual([a, null]);
    });

    it('the wheel is taken by a widget that uses it, otherwise passes through', () => {
        class W extends Probe { onWheel(e) { this.log.push(`wheel:${e.wheelY}`); return true; } }
        const sv = new W({ x: 0, y: 0, w: 100, h: 100 });
        root.add(sv);
        const taken = host.fire('wheel', { clientX: 10, clientY: 10, deltaY: 100, deltaMode: 0 });
        expect(taken.stopped).toBe(true);
        expect(taken.prevented).toBe(true);
        expect(sv.log).toEqual(['wheel:100']);
        const miss = host.fire('wheel', { clientX: 500, clientY: 500, deltaY: 100, deltaMode: 0 });
        expect(miss.stopped).toBe(false);
        const lines = host.fire('wheel', { clientX: 10, clientY: 10, deltaY: 3, deltaMode: 1 });
        expect(sv.log[1]).toBe('wheel:48');
        expect(lines.stopped).toBe(true);
    });

    it('suppresses the context menu without stopping the event', () => {
        const e = host.fire('contextmenu', {});
        expect(e.prevented).toBe(true);
        expect(e.stopped).toBe(false);
    });
});
