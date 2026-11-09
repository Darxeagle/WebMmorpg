// Widget: the base of every piece of the in-canvas gui. Pure geometry + tree + pointer contract; the Pixi node it owns is created by a
// swappable factory (createGui installs the renderer's Container class), so this file and layout.js run in plain node for tests.
//
// COORDINATES  UI px (core/uiScale.js: CSS px / uiScale). Every widget has x, y (top-left in its PARENT's space), w, h. The root widget of the
//   gui is the whole window at (0, 0); `renderer.guiSize().safe` is the Telegram / device safe-area inset in UI px.
//
// TREE         add(child[, index]) / remove(child[, destroy]) / removeAll([destroy]) / bringToFront(); children draw in order, the last on top.
//   parent, children (read-only arrays), root(), isAttached() (connected to the gui root). onAttach() / onDetach() fire when a subtree gets
//   connected to / cut from the gui root (acquire and release textures there).
//
// LAYOUT       Manual (setPos / setSize), anchored (anchor: 'top-right' + dx / dy, or an object; see layout.js; `to: 'safe'` anchors to the safe
//   rect), or in a Flow (row / column with gap, padding, align, justify, wrap). invalidate() asks for a layout pass: the Gui runs one before the
//   next draw (measure bottom-up, arrange top-down). A widget that changes its own size calls invalidate(). Layout never runs per frame.
//
// VISIBILITY   visible = false hides the widget AND its subtree (no drawing, no hit-testing, skipped by Flow). alpha multiplies the subtree.
//
// POINTERS     interactive = true makes a widget a target. Handlers (override in a subclass or assign the property); `e` is the Pointers event
//   record (see pointers.js), REUSED between calls: never keep it.
//     onPointerDown(e) -> false to DECLINE (the pointer then goes to the next interactive ancestor, finally to the world); anything else = taken
//     onPointerMove(e), onPointerUp(e), onPointerCancel(e)   only for the pointer this widget owns (from taken-down until up / cancel)
//     onTap(e)       after onPointerUp, when the pointer moved less than the slop and lifted inside the widget; once per pointer
//     onEnter(e) / onLeave(e)   mouse hover (no button down)
//     onWheel(e) -> true when it used the wheel (ScrollView); e.wheelY in CSS px
//   hitPad grows the hit area outwards (UI px): small widgets use it to reach the 40 CSS px tap target. A widget with interactive = true and no
//   handler swallows pointers (a window background that must not let taps through to the world).
//
// UPDATE       requestUpdate() puts the widget on the Gui's active list: onUpdate(dtMs) is then called every frame until it returns false.
//   Idle widgets cost nothing per frame.

import { makeAnchor, resolveAnchor, safeRect, flowLayout } from './layout.js';
import { ctx } from './context.js';

/** Stand-in for a Pixi Container in node tests (position.set, addChild, visible, alpha, destroy). */
export class NullNode {
    constructor() {
        this.children = [];
        this.parent = null;
        this.visible = true;
        this.alpha = 1;
        this.mask = null;
        this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } };
        this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y === undefined ? x : y; } };
        this.destroyed = false;
    }

    addChild(c) { return this.addChildAt(c, this.children.length); }

    addChildAt(c, i) {
        if (c.parent) c.parent.removeChild(c);
        this.children.splice(Math.min(i, this.children.length), 0, c);
        c.parent = this;
        return c;
    }

    removeChild(c) {
        const i = this.children.indexOf(c);
        if (i >= 0) { this.children.splice(i, 1); c.parent = null; }
        return c;
    }

    destroy() { this.destroyed = true; }
}

let nodeFactory = () => new NullNode();

/** Installs the factory that makes a widget's display node (createGui does: `() => new renderer.gui.constructor()`). Returns the previous one. */
export function setNodeFactory(fn) {
    const prev = nodeFactory;
    nodeFactory = fn || (() => new NullNode());
    return prev;
}

const anchorRef = { x: 0, y: 0, w: 0, h: 0 };
const anchorOut = { x: 0, y: 0, w: 0, h: 0 };
const safeScratch = { x: 0, y: 0, w: 0, h: 0 };
const flowOut = { w: 0, h: 0 };

export class Widget {
    /**
     * @param {object} [o]
     * @param {number} [o.x] @param {number} [o.y] @param {number} [o.w] @param {number} [o.h]
     * @param {string|object} [o.anchor] anchor shorthand / object (layout.js); dx, dy, ml, mr, mt, mb, to are read from `o` too
     * @param {boolean} [o.visible] @param {number} [o.alpha] @param {boolean} [o.interactive] @param {number} [o.hitPad]
     * @param {string} [o.name] for debugging
     */
    constructor(o = {}) {
        this.name = o.name || this.constructor.name;
        this.x = o.x || 0;
        this.y = o.y || 0;
        this.w = o.w || 0;
        this.h = o.h || 0;
        this.parent = null;
        this.children = [];
        this.anchor = null;
        this.interactive = Boolean(o.interactive);
        this.enabled = true;
        this.hitPad = o.hitPad || 0;
        /** true: children are clipped to this widget's rectangle for hit-testing (ScrollView). */
        this.clipChildren = false;
        this.destroyed = false;
        this._visible = o.visible !== false;
        this._alpha = o.alpha === undefined ? 1 : o.alpha;
        this._attached = false;
        this._rescaleEpoch = ctx.rescaleEpoch;
        this._updating = false;
        /** Tooltip content getter ({name, meta, lines} | null); the gui's tooltip layer shows it on hover / tap (see render/tooltip.js). */
        this.tooltip = null;
        this.node = nodeFactory();
        this.node.visible = this._visible;
        this.node.alpha = this._alpha;
        this.node.position.set(this.x, this.y);
        if (o.anchor) this.setAnchor(o.anchor, o);
    }

    // ---- geometry ---------------------------------------------------------------------------------------------------------------------

    get right() { return this.x + this.w; }
    get bottom() { return this.y + this.h; }

    setPos(x, y) {
        if (x === this.x && y === this.y) return this;
        this.x = x;
        this.y = y;
        this.node.position.set(x, y);
        this._markDirty();
        return this;
    }

    setSize(w, h) {
        if (w === this.w && h === this.h) return this;
        this.w = w;
        this.h = h;
        this.onResize();
        this.invalidate();
        return this;
    }

    /** Layout-time placement: sets the rect without asking for another layout pass; onResize fires when the size changed. */
    place(x, y, w, h) {
        if (x !== this.x || y !== this.y) {
            this.x = x;
            this.y = y;
            this.node.position.set(x, y);
        }
        if (w !== this.w || h !== this.h) {
            this.w = w;
            this.h = h;
            this.onResize();
        }
    }

    /** Anchors this widget in its parent's rect (or the safe rect): see layout.js. `extra` = {dx, dy, ml, mr, mt, mb, to}. */
    setAnchor(spec, extra) {
        this.anchor = spec ? makeAnchor(spec, extra) : null;
        this.invalidate();
        return this;
    }

    // ---- tree -------------------------------------------------------------------------------------------------------------------------

    add(...kids) {
        for (const c of kids) this.addAt(c, this.children.length);
        return this;
    }

    addAt(child, index) {
        if (child.parent) child.parent.remove(child);
        const i = Math.max(0, Math.min(index, this.children.length));
        // The node may also hold the widget's own display objects (a sprite, a mask): place the child's node by its sibling, not by index.
        const before = i < this.children.length ? this.children[i] : null;
        this.children.splice(i, 0, child);
        child.parent = this;
        if (before) this.node.addChildAt(child.node, this.node.children.indexOf(before.node));
        else this.node.addChild(child.node);
        if (this._attached) child._setAttached(true);
        this.invalidate();
        return child;
    }

    remove(child, destroy = false) {
        const i = this.children.indexOf(child);
        if (i < 0) return child;
        this.children.splice(i, 1);
        child.parent = null;
        this.node.removeChild(child.node);
        if (child._attached) child._setAttached(false);
        if (destroy) child.destroy();
        this.invalidate();
        return child;
    }

    removeAll(destroy = false) {
        for (let i = this.children.length - 1; i >= 0; i--) this.remove(this.children[i], destroy);
    }

    bringToFront() {
        const p = this.parent;
        if (p && p.children[p.children.length - 1] !== this) p.addAt(this, p.children.length);
        return this;
    }

    root() {
        let w = this;
        while (w.parent) w = w.parent;
        return w;
    }

    /** True while this widget is connected to the gui root. */
    isAttached() { return this._attached; }

    _setAttached(on) {
        if (this._attached === on) return;
        this._attached = on;
        // A widget parked out of the tree (the other orientation's HUD pieces) misses rescaleTree while the panel / text textures are dropped and
        // redrawn for the new scale: it would come back holding destroyed textures (Pixi then throws while drawing). Catch up before it shows.
        if (on && this._rescaleEpoch !== ctx.rescaleEpoch) this.rescaleTree();
        if (on) this.onAttach(); else this.onDetach();
        for (const c of this.children) c._setAttached(on);
    }

    // ---- state ------------------------------------------------------------------------------------------------------------------------

    get visible() { return this._visible; }
    set visible(v) {
        v = Boolean(v);
        if (v === this._visible) return;
        this._visible = v;
        this.node.visible = v;
        this._markDirty();
        this.invalidate();
    }

    get alpha() { return this._alpha; }
    set alpha(a) {
        if (a === this._alpha) return;
        this._alpha = a;
        this.node.alpha = a;
        this._markDirty();
    }

    /** Asks for a layout pass before the next draw (and a redraw). */
    invalidate() {
        const g = ctx.gui;
        if (g) g.requestLayout();
    }

    /** Asks for a redraw only (no layout change). */
    _markDirty() {
        const g = ctx.gui;
        if (g) g.markDirty();
    }

    /** Puts the widget on the gui's per-frame list; onUpdate(dtMs) returns false when it is idle again. */
    requestUpdate() {
        if (this._updating || this.destroyed) return;
        const g = ctx.gui;
        if (!g) return;
        this._updating = true;
        g.activate(this);
    }

    // ---- hit testing ------------------------------------------------------------------------------------------------------------------

    /** Whether (lx, ly) in this widget's own space is inside its hit area (the rect grown by hitPad). */
    contains(lx, ly) {
        const p = this.hitPad;
        return lx >= -p && ly >= -p && lx < this.w + p && ly < this.h + p;
    }

    /**
     * The deepest interactive visible widget at (lx, ly) in THIS widget's space, children first and the topmost sibling first; null when none.
     * Pure geometry: no allocation.
     */
    pick(lx, ly) {
        if (!this._visible) return null;
        if (this.clipChildren && !(lx >= 0 && ly >= 0 && lx < this.w && ly < this.h)) return null;
        const kids = this.children;
        for (let i = kids.length - 1; i >= 0; i--) {
            const c = kids[i];
            if (!c._visible) continue;
            const hit = c.pick(lx - c.x, ly - c.y);
            if (hit) return hit;
        }
        return this.interactive && this.contains(lx, ly) ? this : null;
    }

    /** Position of this widget's origin in root space, written into `out` {x, y}. */
    globalPos(out) {
        let x = 0;
        let y = 0;
        for (let w = this; w; w = w.parent) { x += w.x; y += w.y; }
        out.x = x;
        out.y = y;
        return out;
    }

    /** Converts a root-space point to this widget's space (written into `out`). */
    toLocal(gx, gy, out) {
        this.globalPos(out);
        out.x = gx - out.x;
        out.y = gy - out.y;
        return out;
    }

    // ---- hooks (override) -------------------------------------------------------------------------------------------------------------

    onAttach() {}
    onDetach() {}
    onResize() {}
    /** Layout, step 1 (bottom-up): a widget whose size comes from its content computes it here. */
    onMeasure() {}
    /** Layout, step 2 (top-down): place the children. The default positions anchored children. */
    onArrange() { this.arrangeAnchored(); }
    /** The gui scale, the render resolution or the text cache changed: re-fetch textures made for the old scale (Label, Panel, Icon, Button, Slot...). */
    onRescale() {}
    onUpdate(dtMs) { return false; }
    onPointerDown(e) { return true; }
    onPointerMove(e) {}
    onPointerUp(e) {}
    onPointerCancel(e) {}
    onTap(e) {}
    onEnter(e) {}
    onLeave(e) {}
    onWheel(e) { return false; }
    onDestroy() {}

    /** Calls onRescale on the subtree, children first (a parent re-measures with its children's new sizes). */
    rescaleTree() {
        for (const c of this.children) c.rescaleTree();
        this._rescaleEpoch = ctx.rescaleEpoch;
        this.onRescale();
    }

    // ---- layout pass --------------------------------------------------------------------------------------------------------------------

    /** Runs a full layout (measure, then arrange) for this subtree. The Gui calls it on the root. */
    layoutTree() {
        this._measure();
        this._arrange();
    }

    _measure() {
        for (const c of this.children) if (c._visible) c._measure();
        this.onMeasure();
    }

    _arrange() {
        this.onArrange();
        for (const c of this.children) if (c._visible) c._arrange();
    }

    /** Places the children that have an anchor (relative to this widget's rect, or to the safe rect). */
    arrangeAnchored() {
        const g = ctx.gui;
        for (const c of this.children) {
            const a = c.anchor;
            if (!a || !c._visible) continue;
            if (a.to === 'safe' && g) {
                safeRect(g.size, safeScratch);
                // The safe rect is in root space; this widget's origin in root space turns it into local space.
                this.globalPos(anchorRef);
                anchorRef.x = safeScratch.x - anchorRef.x;
                anchorRef.y = safeScratch.y - anchorRef.y;
                anchorRef.w = safeScratch.w;
                anchorRef.h = safeScratch.h;
            } else {
                anchorRef.x = 0;
                anchorRef.y = 0;
                anchorRef.w = this.w;
                anchorRef.h = this.h;
            }
            resolveAnchor(a, c.w, c.h, anchorRef, anchorOut);
            c.place(anchorOut.x, anchorOut.y, anchorOut.w, anchorOut.h);
        }
    }

    // ---- life ---------------------------------------------------------------------------------------------------------------------------

    destroy() {
        if (this.destroyed) return;
        if (this.parent) this.parent.remove(this);
        for (let i = this.children.length - 1; i >= 0; i--) this.children[i].destroy();
        this.destroyed = true;
        this._visible = false;
        this.onDestroy();
        this.node.destroy();
    }
}

/**
 * Row / column container. Children without an anchor flow; children WITH an anchor are anchored to the Flow's rect instead (a badge in a corner).
 * Size: a given w / h is fixed, an omitted one follows the content.
 *   new Flow({ dir: 'row'|'column', gap, crossGap, padding (number | {l,t,r,b}), align: 'start'|'center'|'end'|'stretch' (cross axis),
 *              justify: 'start'|'center'|'end'|'space-between' (main axis, needs a fixed main size), wrap, maxW / maxH (wrapping limit when the
 *              main size is not fixed), w, h })
 */
export class Flow extends Widget {
    constructor(o = {}) {
        super(o);
        this.dir = o.dir || 'row';
        this.gap = o.gap || 0;
        this.crossGap = o.crossGap;
        this.padding = o.padding === undefined ? 0 : o.padding;
        this.align = o.align || 'start';
        this.justify = o.justify || 'start';
        this.wrap = Boolean(o.wrap);
        this.maxW = o.maxW || 0;
        this.maxH = o.maxH || 0;
        this.autoW = o.w === undefined;
        this.autoH = o.h === undefined;
        this._items = [];
    }

    /** Changes flow options (any of dir, gap, crossGap, padding, align, justify, wrap, maxW, maxH) and asks for a layout. */
    configure(o) {
        for (const k of ['dir', 'gap', 'crossGap', 'padding', 'align', 'justify', 'wrap', 'maxW', 'maxH']) if (o[k] !== undefined) this[k] = o[k];
        this.invalidate();
        return this;
    }

    _flowOptions(useFixed) {
        const row = this.dir === 'row';
        const fixedMain = row ? !this.autoW : !this.autoH;
        const fixedCross = row ? !this.autoH : !this.autoW;
        const maxMain = row ? this.maxW : this.maxH;
        const pad = typeof this.padding === 'number' ? { l: this.padding, r: this.padding, t: this.padding, b: this.padding } : this.padding;
        const padMain = row ? (pad.l || 0) + (pad.r || 0) : (pad.t || 0) + (pad.b || 0);
        let limit = 0;
        if (this.wrap) {
            if (fixedMain) limit = (row ? this.w : this.h) - padMain;
            else if (maxMain > 0) limit = maxMain - padMain;
        }
        return {
            dir: this.dir, gap: this.gap, crossGap: this.crossGap, padding: this.padding, align: this.align, justify: this.justify, wrap: this.wrap, limit,
            mainSize: useFixed && fixedMain ? (row ? this.w : this.h) : undefined,
            crossSize: useFixed && fixedCross ? (row ? this.h : this.w) : undefined,
        };
    }

    _collect() {
        const items = this._items;
        items.length = 0;
        for (const c of this.children) if (c._visible && !c.anchor) items.push(c);
        return items;
    }

    onMeasure() {
        const items = this._collect();
        flowLayout(items, this._flowOptions(true), flowOut);
        const w = this.autoW ? flowOut.w : this.w;
        const h = this.autoH ? flowOut.h : this.h;
        if (w !== this.w || h !== this.h) { this.w = w; this.h = h; this.onResize(); }
    }

    onArrange() {
        const items = this._collect();
        flowLayout(items, this._flowOptions(true), flowOut);
        // The flowLayout placed the items through item.place(); anchored children go relative to the final rect.
        this.arrangeAnchored();
    }
}
