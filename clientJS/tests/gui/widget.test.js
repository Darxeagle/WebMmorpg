import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Widget, Flow } from '../../src/gui/core/widget.js';
import { Container } from '../../src/render/pixiDeps.js';
import { makeEnv } from './helpers.js';

let env;
beforeEach(() => { env = makeEnv(); });
afterEach(() => env.dispose());

const w = (o) => new Widget(o);

describe('Widget tree', () => {
    it('add / remove / reparent keep parent and nodes in step', () => {
        const a = w();
        const b = w();
        const c = w();
        a.add(b, c);
        expect(b.parent).toBe(a);
        expect(a.node.children).toEqual([b.node, c.node]);
        b.add(c); // reparent
        expect(a.children).toEqual([b]);
        expect(c.parent).toBe(b);
        a.remove(b);
        expect(b.parent).toBe(null);
        expect(a.node.children).toEqual([]);
    });
    it('bringToFront reorders children and nodes', () => {
        const a = w();
        const x = w();
        const y = w();
        a.add(x, y);
        x.bringToFront();
        expect(a.children).toEqual([y, x]);
        expect(a.node.children).toEqual([y.node, x.node]);
    });
    it('child nodes are placed by sibling, around the own display objects of a widget', () => {
        const a = w();
        const own = new Container();
        a.node.addChild(own); // e.g. a Label's sprite or a Panel's slice
        const x = w();
        const y = w();
        a.add(x, y);
        const z = w();
        a.addAt(z, 0);
        expect(a.node.children).toEqual([own, z.node, x.node, y.node]);
        y.bringToFront();
        z.bringToFront();
        expect(a.node.children).toEqual([own, x.node, y.node, z.node]);
    });
    it('attach / detach hooks fire for the whole subtree', () => {
        const log = [];
        class T extends Widget {
            onAttach() { log.push('on:' + this.name); }
            onDetach() { log.push('off:' + this.name); }
        }
        const root = w();
        root._setAttached(true);
        const a = new T({ name: 'a' });
        const b = new T({ name: 'b' });
        a.add(b);
        root.add(a);
        expect(log).toEqual(['on:a', 'on:b']);
        root.remove(a);
        expect(log).toEqual(['on:a', 'on:b', 'off:a', 'off:b']);
    });
    it('destroy detaches and destroys children once', () => {
        const a = w();
        const b = w();
        a.add(b);
        a.destroy();
        expect(b.destroyed).toBe(true);
        a.destroy(); // idempotent
    });
    it('invalidate and visibility ask the gui for a layout', () => {
        const a = w({ w: 5, h: 5 });
        const before = env.gui.layoutRequests;
        a.setSize(10, 10);
        a.visible = false;
        expect(env.gui.layoutRequests).toBeGreaterThan(before);
        expect(a.node.visible).toBe(false);
        a.alpha = 0.5;
        expect(a.node.alpha).toBe(0.5);
    });
});

describe('hit testing', () => {
    it('picks the topmost interactive child, children before the parent', () => {
        const root = w({ w: 200, h: 200 });
        const panel = w({ x: 10, y: 10, w: 100, h: 100, interactive: true });
        const back = w({ x: 0, y: 0, w: 50, h: 50, interactive: true });
        const front = w({ x: 25, y: 25, w: 50, h: 50, interactive: true });
        panel.add(back, front);
        root.add(panel);
        expect(root.pick(40, 40)).toBe(front); // overlap: the later sibling wins
        expect(root.pick(15, 15)).toBe(back);
        expect(root.pick(100, 100)).toBe(panel); // inside the panel, outside the children
        expect(root.pick(150, 150)).toBe(null);
    });
    it('skips invisible widgets and non-interactive ones', () => {
        const root = w({ w: 100, h: 100 });
        const a = w({ w: 100, h: 100, interactive: true });
        const b = w({ w: 100, h: 100 });
        root.add(a, b);
        expect(root.pick(5, 5)).toBe(a); // b is on top but not interactive
        a.visible = false;
        expect(root.pick(5, 5)).toBe(null);
    });
    it('hitPad grows the hit area', () => {
        const root = w({ w: 100, h: 100 });
        const b = w({ x: 50, y: 50, w: 10, h: 10, interactive: true, hitPad: 15 });
        root.add(b);
        expect(root.pick(40, 40)).toBe(b);
        expect(root.pick(30, 30)).toBe(null);
    });
    it('clipChildren confines picking to the rectangle', () => {
        const root = w({ w: 100, h: 100 });
        const clip = w({ w: 50, h: 50 });
        clip.clipChildren = true;
        const kid = w({ x: 40, y: 40, w: 50, h: 50, interactive: true });
        clip.add(kid);
        root.add(clip);
        expect(root.pick(45, 45)).toBe(kid);
        expect(root.pick(60, 60)).toBe(null);
    });
    it('toLocal accounts for every ancestor offset', () => {
        const root = w();
        const a = w({ x: 10, y: 20 });
        const b = w({ x: 5, y: 5 });
        root.add(a);
        a.add(b);
        const o = { x: 0, y: 0 };
        b.toLocal(100, 100, o);
        expect(o).toEqual({ x: 85, y: 75 });
    });
});

describe('layout pass', () => {
    it('anchors children to the parent rect', () => {
        const root = w({ w: 300, h: 200 });
        const kid = w({ w: 40, h: 20, anchor: 'bottom-right', dx: 10, dy: 5 });
        root.add(kid);
        root.layoutTree();
        expect(kid).toMatchObject({ x: 250, y: 175 });
        root.place(0, 0, 100, 100);
        root.layoutTree();
        expect(kid).toMatchObject({ x: 50, y: 75 });
    });
    it('anchors to the safe rect', () => {
        env.gui.size.safe = { l: 20, t: 30, r: 0, b: 0 };
        const root = w({ w: 300, h: 200 });
        const kid = w({ w: 40, h: 20, anchor: 'top-left', to: 'safe', dx: 4, dy: 4 });
        root.add(kid);
        root.layoutTree();
        expect(kid).toMatchObject({ x: 24, y: 34 });
    });
    it('Flow sizes itself from its children and places them', () => {
        const f = new Flow({ dir: 'column', gap: 4, padding: 6 });
        f.add(w({ w: 30, h: 10 }), w({ w: 50, h: 10 }));
        f.layoutTree();
        expect(f).toMatchObject({ w: 62, h: 6 + 10 + 4 + 10 + 6 });
        expect(f.children[1]).toMatchObject({ x: 6, y: 20 });
    });
    it('Flow skips invisible children and anchors anchored ones to itself', () => {
        const f = new Flow({ dir: 'row', gap: 2 });
        const a = w({ w: 10, h: 10 });
        const hidden = w({ w: 10, h: 10, visible: false });
        const b = w({ w: 10, h: 10 });
        const badge = w({ w: 4, h: 4, anchor: 'top-right' });
        f.add(a, hidden, b, badge);
        f.layoutTree();
        expect(f.w).toBe(22);
        expect(b.x).toBe(12);
        expect(badge).toMatchObject({ x: 18, y: 0 });
    });
    it('a wrapping Flow with a fixed width breaks lines', () => {
        const f = new Flow({ dir: 'row', gap: 2, wrap: true, justify: 'center', w: 100 });
        for (let i = 0; i < 5; i++) f.add(w({ w: 44, h: 44 }));
        f.layoutTree();
        expect(f.h).toBe(44 * 3 + 4);
    });
});

describe('update list', () => {
    it('requestUpdate registers once and onUpdate false leaves', () => {
        let n = 0;
        class T extends Widget { onUpdate() { return ++n < 3; } }
        const t = new T();
        t.requestUpdate();
        t.requestUpdate();
        expect(env.gui.active).toHaveLength(1);
        env.gui.tick(16);
        env.gui.tick(16);
        env.gui.tick(16);
        expect(n).toBe(3);
        expect(env.gui.active).toHaveLength(0);
        t.requestUpdate();
        expect(env.gui.active).toHaveLength(1);
    });
});
