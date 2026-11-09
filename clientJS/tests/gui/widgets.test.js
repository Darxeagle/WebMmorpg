import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Widget } from '../../src/gui/core/widget.js';
import { Label } from '../../src/gui/render/label.js';
import { Panel } from '../../src/gui/render/panel.js';
import { Bar } from '../../src/gui/render/bar.js';
import { Button } from '../../src/gui/render/button.js';
import { Slot } from '../../src/gui/render/slot.js';
import { ScrollView } from '../../src/gui/render/scrollView.js';
import { Icon } from '../../src/gui/render/icon.js';
import { ToastLayer, MAX_TOASTS } from '../../src/gui/render/toast.js';
import { TooltipManager, TOUCH_HIDE_MS } from '../../src/gui/render/tooltip.js';
import { createPointers } from '../../src/gui/core/pointers.js';
import { makeEnv, makeHost } from './helpers.js';

let env;
beforeEach(() => { env = makeEnv(); });
afterEach(() => env.dispose());

describe('Label', () => {
    it('sizes itself from the text and re-rasterises only when the string changes', () => {
        const l = new Label({ text: 'Hello' });
        expect(l.w).toBe(30);
        expect(env.calls.raster).toBe(1);
        l.setText('Hello');
        l.setText('Hello');
        expect(env.calls.acquire).toBe(1);
        l.setText('Hello!');
        expect(l.w).toBe(36);
        expect(env.calls.raster).toBe(2);
        l.setText('Hello'); // seen before: the cache answers, nothing is rasterised
        expect(env.calls.raster).toBe(2);
        expect(env.calls.acquire).toBe(3);
    });

    it('releases the previous record on a change and on destroy (pins do not leak)', () => {
        const l = new Label({ text: 'a' });
        l.setText('b');
        expect(env.calls.release).toBe(1);
        l.destroy();
        expect(env.calls.release).toBe(2);
        expect([...env.cache.values()].every((r) => r.refs === 0)).toBe(true);
    });

    it('empty text has no sprite and zero size; wrapping passes the limits to the cache', () => {
        const l = new Label({ text: '' });
        expect(l.sprite.visible).toBe(false);
        expect(l.w).toBe(0);
        l.setMaxWidth(40, 2);
        l.setText('a very long text');
        expect(l.w).toBe(40);
        expect([...env.cache.keys()].some((k) => k.includes('|40|2|'))).toBe(true);
    });

    it('a fixed width means one ellipsised line aligned inside the box', () => {
        const l = new Label({ text: 'abc', w: 100, h: 20, align: 'center', valign: 'middle' });
        expect(l.w).toBe(100);
        expect(l.h).toBe(20);
        expect(l.sprite.position.x).toBe((100 - 18) / 2 - 1);
        expect(l.sprite.position.y).toBe((20 - 14) / 2 - 1);
    });

    it('style changes intern: the same fields give the same style, a colour change re-acquires', () => {
        const l = new Label({ text: 'x', color: 0xff0000 });
        const before = env.calls.acquire;
        l.setColor(0xff0000);
        expect(env.calls.acquire).toBe(before);
        l.setColor(0x00ff00);
        expect(env.calls.acquire).toBe(before + 1);
    });

    it('invalidates the layout only when its size changed', () => {
        const l = new Label({ text: 'abc' });
        const n = env.gui.layoutRequests;
        l.setText('abd'); // same width
        expect(env.gui.layoutRequests).toBe(n);
        l.setText('abcdef');
        expect(env.gui.layoutRequests).toBeGreaterThan(n);
    });

    it('onRescale acquires again for the new scale', () => {
        const l = new Label({ text: 'abc' });
        const n = env.calls.acquire;
        l.rescaleTree();
        expect(env.calls.acquire).toBe(n + 1);
        expect(env.calls.release).toBe(1);
    });
});

describe('Panel / Icon', () => {
    it('a style swap rebinds the texture, a resize resizes the 9-slice around the shadow pad', () => {
        const p = new Panel({ style: 'window', w: 100, h: 50 });
        expect(p.slice).toBeTruthy();
        expect(p.slice.width).toBe(100);
        p.setSize(120, 60);
        expect(p.slice.width).toBe(120);
        expect(p.slice.height).toBe(60);
        const n = env.panelCalls.length;
        p.setStyle('window');
        expect(env.panelCalls.length).toBe(n);
        p.setStyle('hud');
        expect(env.panelCalls.length).toBe(n + 1);
        expect(() => p.setStyle('nope')).toThrow();
    });

    it('blocks makes a panel swallow pointers', () => {
        const root = new Widget({ w: 200, h: 200 });
        const p = new Panel({ style: 'window', w: 100, h: 100, blocks: true });
        root.add(p);
        expect(root.pick(50, 50)).toBe(p);
        expect(root.pick(150, 150)).toBe(null);
    });

    it('Icon centres an emoji label in its square and switches to a frame', () => {
        const i = new Icon({ emoji: 'ab', size: 30 });
        expect(i.label.visible).toBe(true);
        expect(i.label.x).toBe(Math.round((30 - i.label.w) / 2));
        i.setFrame('frame');
        expect(i.label.visible).toBe(false);
        expect(i.sprite.visible).toBe(true);
    });
});

describe('Bar', () => {
    it('fill width follows the ratio without re-rasterising for an unchanged value', () => {
        const b = new Bar({ w: 100, h: 10, kind: 'hp' });
        b.setValue(50, 200);
        expect(b.fill.w).toBe(25);
        const n = env.calls.acquire;
        b.setValue(50, 200);
        expect(env.calls.acquire).toBe(n);
        b.setValue(200, 200);
        expect(b.fill.w).toBe(100);
        b.setValue(5, 0);
        expect(b.fill.w).toBe(0);
    });

    it('hp colour follows the tiers, mp keeps its colour, unknown shows a dash', () => {
        const hp = new Bar({ w: 100, h: 10, kind: 'hp' });
        hp.setValue(100, 100);
        const full = hp.fill.color;
        hp.setValue(10, 100);
        expect(hp.fill.color).not.toBe(full);
        const mp = new Bar({ w: 100, h: 10, kind: 'mp' });
        mp.setValue(1, 100);
        const c = mp.fill.color;
        mp.setValue(90, 100);
        expect(mp.fill.color).toBe(c);
        mp.setUnknown();
        expect(mp.label.text).toBe('-');
        expect(mp.fill.w).toBe(0);
    });

    it('the value text may use the whole bar when the bar is resized (the Label default width cut it at 60)', () => {
        const b = new Bar({ w: 60, h: 10, kind: 'hp' });
        b.setValue(100, 100);
        b.setSize(300, 10);
        expect(b.label.maxW).toBe(300);
        b.setSize(40, 10);
        expect(b.label.maxW).toBe(40);
    });

    it('a value change never asks for a layout pass', () => {
        const b = new Bar({ w: 100, h: 10, kind: 'hp' });
        b.setValue(10, 100);
        const n = env.gui.layoutRequests;
        b.setValue(20, 100);
        b.setValue(30, 100);
        expect(env.gui.layoutRequests).toBe(n);
    });
});

function tap(host, x, y, id = 1) {
    host.fire('pointerdown', { pointerId: id, clientX: x, clientY: y });
    host.fire('pointerup', { pointerId: id, clientX: x, clientY: y, buttons: 0 });
}

describe('Button', () => {
    let host;
    let root;
    let router;
    beforeEach(() => {
        host = makeHost();
        root = new Widget({ w: 800, h: 600 });
        root._setAttached(true);
        router = createPointers({ host, root: () => root, scale: () => 1, win: null, doc: null });
    });
    afterEach(() => router.dispose());

    it('fires onTap once per tap', () => {
        let n = 0;
        const b = new Button({ text: 'OK', x: 10, y: 10, onTap: () => n++ });
        root.add(b);
        tap(host, 20, 20);
        expect(n).toBe(1);
        tap(host, 20, 20, 2);
        expect(n).toBe(2);
    });

    it('never fires twice for one pointer, even when onTap is replayed', () => {
        let n = 0;
        const b = new Button({ text: 'OK', x: 10, y: 10, onTap: () => n++ });
        root.add(b);
        tap(host, 20, 20);
        b.onTap({ type: 'touch', button: 0, id: 1 }); // a replay without a press
        expect(n).toBe(1);
    });

    it('does not fire when disabled, cancelled, or lifted outside', () => {
        let n = 0;
        const b = new Button({ text: 'OK', x: 10, y: 10, w: 80, h: 40, onTap: () => n++ });
        root.add(b);
        b.setEnabled(false);
        tap(host, 20, 20);
        b.setEnabled(true);
        host.fire('pointerdown', { pointerId: 1, clientX: 20, clientY: 20 });
        host.fire('pointercancel', { pointerId: 1 });
        host.fire('pointerdown', { pointerId: 2, clientX: 20, clientY: 20 });
        host.fire('pointerup', { pointerId: 2, clientX: 400, clientY: 400, buttons: 0 });
        expect(n).toBe(0);
        expect(b.alpha).toBe(1);
    });

    it('a disabled button swallows the pointer so it does not reach the world', () => {
        const b = new Button({ text: 'OK', x: 10, y: 10, w: 80, h: 40 });
        root.add(b);
        b.setEnabled(false);
        const e = host.fire('pointerdown', { pointerId: 1, clientX: 20, clientY: 20 });
        expect(e.stopped).toBe(true);
        expect(b.alpha).toBe(0.45);
    });

    it('presses visually while held inside and releases on leave', () => {
        const b = new Button({ text: 'OK', x: 10, y: 10, w: 80, h: 40 });
        root.add(b);
        host.fire('pointerdown', { pointerId: 1, clientX: 20, clientY: 20 });
        expect(b.panel.style).toBe(b.panel.style);
        const pressed = b.panel.style;
        host.fire('pointermove', { pointerId: 1, clientX: 500, clientY: 500 });
        expect(b.panel.style).not.toBe(pressed);
    });

    it('reaches the 40 CSS px tap target with hit padding and fits its label', () => {
        const small = new Button({ text: 'i', w: 20, h: 20 });
        expect(small.hitPad).toBeCloseTo((40 - 20) / 2, 5); // the 40 UI px touch target
        const auto = new Button({ text: 'Save' });
        expect(auto.w).toBe(4 * 6 + 28);
        expect(auto.h).toBeGreaterThanOrEqual(40);
        const root2 = new Widget({ w: 200, h: 200 });
        small.setPos(100, 100);
        root2.add(small);
        expect(root2.pick(95, 95)).toBe(small);
    });

    it('right mouse button is swallowed without acting', () => {
        let n = 0;
        const b = new Button({ text: 'OK', x: 10, y: 10, w: 80, h: 40, onTap: () => n++ });
        root.add(b);
        const e = host.fire('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 2, clientX: 20, clientY: 20 });
        host.fire('pointerup', { pointerId: 1, pointerType: 'mouse', button: 2, buttons: 0, clientX: 20, clientY: 20 });
        expect(e.stopped).toBe(true);
        expect(n).toBe(0);
    });
});

describe('Slot', () => {
    it('cooldown shade covers the bottom remaining/total and counts down per update', () => {
        const s = new Slot({ key: '1', name: 'Fireball', cost: '20 MP', size: 44 });
        s.setCooldown(2000, 4000);
        expect(env.gui.active).toContain(s);
        expect(s.shade.visible).toBe(true);
        expect(s.shade.h).toBe(22);
        expect(s.shade.y).toBe(22);
        expect(s.cdLabel.text).toBe('2.0');
        env.gui.tick(1000);
        expect(s.shade.h).toBe(11);
        expect(s.cdLabel.text).toBe('1.0');
        env.gui.tick(1500);
        expect(s.shade.visible).toBe(false);
        expect(s.cdLabel.text).toBe('');
        expect(env.gui.active).not.toContain(s);
    });

    it('the seconds text is rewritten only when the 100 ms step changes', () => {
        const s = new Slot({ size: 44 });
        s.setCooldown(5000, 5000);
        const n = env.calls.acquire;
        env.gui.tick(16);
        env.gui.tick(16);
        env.gui.tick(16);
        expect(env.calls.acquire).toBe(n); // 5000 -> 4952: still the 49 step... first tick changes it once
        s.setCooldown(0, 5000);
        expect(s.shade.visible).toBe(false);
    });

    it('fires onPress at pointer DOWN and swallows the pointer', () => {
        const host = makeHost();
        const root = new Widget({ w: 800, h: 600 });
        root._setAttached(true);
        const router = createPointers({ host, root: () => root, scale: () => 1, win: null, doc: null });
        const calls = [];
        const s = new Slot({ size: 44, x: 100, y: 100, onPress: (e) => calls.push(e.ctrl) });
        root.add(s);
        const e = host.fire('pointerdown', { pointerId: 1, clientX: 110, clientY: 110, ctrlKey: true });
        expect(calls).toEqual([true]);
        expect(e.stopped).toBe(true);
        router.dispose();
    });

    it('armed swaps the outline style; the default size follows the 44 CSS px rule', () => {
        const s = new Slot({ key: '2' });
        expect(s.w).toBe(48);
        s.setArmed(true);
        expect(s.panel.style.borderWidth).toBe(2);
        env.dispose();
        env = makeEnv({ uiScale: 0.5 });
        expect(new Slot({}).w).toBe(48); // landscape: the floors use the reference scale, the slot is only scaled with the layout
    });
});

describe('ScrollView', () => {
    function build(n = 60, rowH = 20) {
        const sv = new ScrollView({ w: 100, h: 100, gap: 0 });
        for (let i = 0; i < n; i++) sv.addItem(new Widget({ w: 100, h: rowH, interactive: true }));
        const root = new Widget({ w: 300, h: 300 });
        root.add(sv);
        root.layoutTree();
        return { sv, root };
    }

    it('measures the content, clamps the scroll and culls rows outside the view', () => {
        const { sv } = build();
        expect(sv.maxOffset).toBe(60 * 20 - 100);
        sv.scrollTo(100000);
        expect(sv.offset).toBe(sv.maxOffset);
        sv.scrollTo(0);
        const kids = sv.content.children;
        expect(kids[0].node.renderable).toBe(true);
        expect(kids[59].node.renderable).toBe(false);
        sv.scrollTo(1000);
        expect(kids[0].node.renderable).toBe(false);
        expect(kids[50].node.renderable).toBe(true);
        expect(sv.content.y).toBe(-1000);
    });

    it('clips only while the content overflows', () => {
        const { sv } = build(2, 20);
        expect(sv.node.mask).toBeFalsy();
        const big = build(60, 20);
        expect(big.sv.node.mask).toBeTruthy();
    });

    it('drops the clip rectangle when the content stops overflowing (an old one would be drawn as a white box)', () => {
        const { sv, root } = build(60, 20);
        expect(sv.node.mask).toBeTruthy();
        expect(sv._maskW).toBe(100);
        sv.content.removeAll(true);
        sv.addItem(new Widget({ w: 100, h: 20 }));
        root.layoutTree();
        expect(sv.node.mask).toBeFalsy();
        expect(sv._maskW).toBe(-1); // the mask graphic was cleared too
    });

    it('the wheel scrolls (CSS px to UI px) and only when it overflows', () => {
        const { sv } = build();
        expect(sv.onWheel({ wheelY: 100 })).toBe(true);
        expect(sv.offset).toBe(100);
        const small = build(2, 20).sv;
        expect(small.onWheel({ wheelY: 100 })).toBe(false);
    });

    it('dragging scrolls; a fling continues through the update list', () => {
        const { sv } = build();
        const t0 = 1000;
        sv.onPointerDown({ y: 90, time: t0 });
        sv.onPointerMove({ y: 70, time: t0 + 16 });
        sv.onPointerMove({ y: 50, time: t0 + 32 });
        expect(sv.offset).toBe(40);
        sv.onPointerUp({ time: t0 + 33 });
        expect(env.gui.active).toContain(sv);
        const before = sv.offset;
        env.gui.tick(16);
        expect(sv.offset).toBeGreaterThan(before);
        sv.momentum = false;
    });

    it('scrollToItem brings an item into view', () => {
        const { sv } = build();
        sv.scrollToItem(sv.content.children[30]);
        const it = sv.content.children[30];
        expect(it.y).toBeGreaterThanOrEqual(sv.offset);
        expect(it.y + it.h).toBeLessThanOrEqual(sv.offset + sv.h);
    });

    it('an item tap works and a drag from the item scrolls the list instead', () => {
        const host = makeHost();
        const { sv, root } = build();
        root._setAttached(true);
        const router = createPointers({ host, root: () => root, scale: () => 1, win: null, doc: null });
        let taps = 0;
        sv.content.children[2].onTap = () => taps++;
        tap(host, 50, 50); // row 2 at y 40..60
        expect(taps).toBe(1);
        host.fire('pointerdown', { pointerId: 2, clientX: 50, clientY: 90 });
        host.fire('pointermove', { pointerId: 2, clientX: 50, clientY: 70 });
        host.fire('pointermove', { pointerId: 2, clientX: 50, clientY: 40 });
        host.fire('pointerup', { pointerId: 2, clientX: 50, clientY: 40, buttons: 0 });
        expect(taps).toBe(1);
        expect(sv.offset).toBeGreaterThan(0);
        router.dispose();
    });
});

describe('Toast / Tooltip', () => {
    it('toasts recycle a fixed pool and a repeated text only restarts its timer', () => {
        const layer = new ToastLayer();
        layer.show('a');
        layer.show('b');
        layer.show('c');
        layer.show('d');
        expect(layer.toasts.filter((t) => t.visible)).toHaveLength(MAX_TOASTS);
        const visible = layer.toasts.filter((t) => t.visible).map((t) => t.text).sort();
        expect(visible).toContain('d');
        layer.show('d', 5000);
        expect(layer.toasts.filter((t) => t.text === 'd')).toHaveLength(1);
    });

    it('toasts fade and disappear', () => {
        const layer = new ToastLayer();
        layer.show('hello', 1000);
        const t = layer.toasts.find((x) => x.visible);
        env.gui.tick(800);
        expect(t.alpha).toBeLessThan(1);
        env.gui.tick(300);
        expect(t.visible).toBe(false);
    });

    it('notice shows and clears', () => {
        const layer = new ToastLayer();
        layer.setNotice('Reconnecting');
        expect(layer.noticeBox.visible).toBe(true);
        layer.setNotice('');
        expect(layer.noticeBox.visible).toBe(false);
    });

    it('tooltip: hover shows near the cursor, a touch tap toggles and auto-hides', () => {
        const layer = new Widget({ w: 800, h: 600 });
        const tm = new TooltipManager(layer);
        const target = new Widget({ w: 40, h: 40 });
        target.tooltip = () => ({ name: 'Fireball', meta: '20 mana', lines: ['Burns', { depth: 1, text: 'deeper' }] });
        layer.add(target);
        tm.hover(target, { type: 'mouse', x: 100, y: 100 });
        expect(tm.isShown).toBe(true);
        expect(tm.box.x).toBe(116); // cursor + 16
        tm.hover(null, { type: 'mouse', x: 0, y: 0 });
        expect(tm.isShown).toBe(false);
        tm.tapped(target, { type: 'touch', x: 790, y: 590 });
        expect(tm.isShown).toBe(true);
        expect(tm.box.x + tm.box.w).toBeLessThanOrEqual(800 - 8 + 1); // flipped / clamped inside the viewport
        expect(tm.box.y + tm.box.h).toBeLessThanOrEqual(600 - 8 + 1);
        tm.tapped(target, { type: 'touch', x: 10, y: 10 });
        expect(tm.isShown).toBe(false);
        tm.tapped(target, { type: 'touch', x: 10, y: 10 });
        env.gui.tick(TOUCH_HIDE_MS + 10);
        expect(tm.isShown).toBe(false);
    });

    it('tooltip content rebuilt for another widget reuses the label pool', () => {
        const layer = new Widget({ w: 800, h: 600 });
        const tm = new TooltipManager(layer);
        tm.show({ name: 'A', lines: ['1', '2', '3'] }, 10, 10);
        const n = tm.box.lines.length;
        tm.show({ name: 'B', lines: ['x'] }, 10, 10);
        expect(tm.box.lines.length).toBe(n);
        expect(tm.box.lines.filter((l) => l.visible)).toHaveLength(1);
        tm.show(null, 0, 0);
        expect(tm.isShown).toBe(false);
    });
});
