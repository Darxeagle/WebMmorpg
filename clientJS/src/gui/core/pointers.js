// Pointers: THE pointer router of the in-canvas gui. One set of capture-phase listeners on the canvas host element (the element the world input
// listens on, in the bubble phase), so the gui sees every pointer FIRST:
//
//   pointerdown   hit-test the widget tree front-to-back (root.pick). The deepest interactive widget gets onPointerDown(e); if it returns false it
//                 declines and the next interactive ANCESTOR is asked; a widget that takes the pointer OWNS it until up / cancel: every later
//                 move / up / cancel of that pointer id goes to it wherever the finger is. A taken pointer is stopped
//                 (stopImmediatePropagation + preventDefault) so the world never sees it; a pointer nobody takes continues UNTOUCHED to the world
//                 input, and stays the world's even if it later passes over a widget (only the DOWN decides).
//   pointermove   owned: onPointerMove. Not owned: passes through; a mouse with no button down updates hover (onEnter / onLeave, onHover callback).
//   pointerup     owned: onPointerUp, then onTap when the pointer never strayed beyond the slop (10 CSS px) and lifts inside the widget (once).
//   pointercancel / lostpointercapture / window blur / page hidden: owned pointers get onPointerCancel.
//   wheel         the widget under the pointer or its ancestors may take it (onWheel(e) -> true: ScrollView); otherwise it passes through.
//   contextmenu   always prevented (a right click on the gui must not open the browser menu); it is not stopped.
// Pointers are tracked by id: stick + hotbar + a world pinch can all be live at once. A widget destroyed / detached while it owns a pointer
// gets onPointerCancel on that pointer's next event.
//
// Drag steal: if the widget that took the pointer has an ancestor with `scrollable = true` (ScrollView) and the pointer moves beyond the slop,
// the owner is cancelled (onPointerCancel) and the scrollable takes over (onPointerDown at the start point, then onPointerMove): a row in a list
// can be pressed AND the list can be dragged from it. onTap never fires after a steal.
//
// The event record `e` handed to widgets is ONE object per pointer, reused (no per-event allocation):
//   id, type ('mouse'|'touch'|'pen'), button, buttons, x, y (root UI px), lx, ly (the receiving widget's space), dx, dy (since the last event),
//   startX, startY (where the pointer went down), shift, ctrl, time (ms), wheelY (CSS px, wheel only), widget (the receiving widget).

import { metrics } from './theme.js';

export class PointerEvt {
    constructor() {
        this.id = 0;
        this.type = 'mouse';
        this.button = 0;
        this.buttons = 0;
        this.x = 0;
        this.y = 0;
        this.lx = 0;
        this.ly = 0;
        this.dx = 0;
        this.dy = 0;
        this.startX = 0;
        this.startY = 0;
        this.shift = false;
        this.ctrl = false;
        this.time = 0;
        this.wheelY = 0;
        this.widget = null;
    }
}

const scratch = { x: 0, y: 0 };

class Rec {
    constructor() {
        this.ev = new PointerEvt();
        this.widget = null;
        this.scroller = null;
        this.strayed = false;
        this.stolen = false;
        this.lastX = 0;
        this.lastY = 0;
    }
}

/**
 * @param {object} o
 * @param {EventTarget & {getBoundingClientRect: Function}} o.host   the element to listen on (capture phase)
 * @param {() => import('./widget.js').Widget} o.root  the gui root widget
 * @param {() => number} o.scale   CSS px per UI px right now
 * @param {(target: any, e: PointerEvt) => void} [o.onHover]   mouse hover (target = deepest interactive widget under the mouse or null), every mouse move
 * @param {(widget: any, e: PointerEvt) => void} [o.onTap]     after a widget's own onTap (the tooltip layer toggles touch tooltips from here)
 * @param {Window} [o.win] @param {Document} [o.doc]
 * @param {number} [o.slopCss]
 * @returns {{cancelAll(): void, release(widget): void, owned(id): any, count(): number, hovered(): any, dispose(): void}}
 */
export function createPointers({ host, root, scale, onHover = null, onTap = null, win = globalThis.window, doc = globalThis.document, slopCss = metrics.tapSlopCss, clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) }) {
    /** @type {Map<number, Rec>} */
    const owners = new Map();
    const pool = [];
    const wheelEv = new PointerEvt();
    let hovered = null;
    const hoverEv = new PointerEvt();

    const acquire = () => pool.pop() || new Rec();
    const free = (rec) => {
        rec.widget = null;
        rec.scroller = null;
        rec.strayed = false;
        rec.stolen = false;
        rec.ev.widget = null;
        pool.push(rec);
    };

    function fill(ev, e, rect, sc) {
        const x = (e.clientX - rect.left) / sc;
        const y = (e.clientY - rect.top) / sc;
        ev.dx = x - ev.x;
        ev.dy = y - ev.y;
        ev.x = x;
        ev.y = y;
        ev.id = e.pointerId;
        ev.type = e.pointerType || 'mouse';
        ev.button = e.button | 0;
        ev.buttons = e.buttons | 0;
        ev.shift = Boolean(e.shiftKey);
        ev.ctrl = Boolean(e.ctrlKey);
        ev.time = clock();
        ev.wheelY = 0;
    }

    /** Sets e.lx / e.ly / e.widget for `w`. */
    function aim(ev, w) {
        w.toLocal(ev.x, ev.y, scratch);
        ev.lx = scratch.x;
        ev.ly = scratch.y;
        ev.widget = w;
    }

    const stop = (e) => {
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        else if (e.stopPropagation) e.stopPropagation();
        if (e.preventDefault) e.preventDefault();
    };

    function unhost(id) {
        if (host.releasePointerCapture) { try { host.releasePointerCapture(id); } catch { /* already gone */ } }
    }

    function finish(rec) {
        owners.delete(rec.ev.id);
        unhost(rec.ev.id);
        free(rec);
    }

    function cancelRec(rec) {
        const w = rec.widget;
        if (w && !w.destroyed) {
            aim(rec.ev, w);
            w.onPointerCancel(rec.ev);
        }
        finish(rec);
    }

    /** True when the owner is gone (destroyed or cut from the tree): the pointer is cancelled. */
    function ownerGone(rec) {
        const w = rec.widget;
        return !w || w.destroyed || !w.isAttached();
    }

    function onDown(e) {
        const r = root();
        if (!r) return;
        const old = owners.get(e.pointerId);
        if (old) cancelRec(old);
        const sc = scale();
        const rect = host.getBoundingClientRect();
        const rec = acquire();
        const ev = rec.ev;
        ev.x = 0;
        ev.y = 0;
        fill(ev, e, rect, sc);
        ev.dx = 0;
        ev.dy = 0;
        ev.startX = ev.x;
        ev.startY = ev.y;
        const target = r.pick(ev.x, ev.y);
        let taken = null;
        for (let w = target; w; w = w.parent) {
            if (!w.interactive) continue;
            aim(ev, w);
            if (w.onPointerDown(ev) !== false) { taken = w; break; }
        }
        if (!taken) { free(rec); return; }
        rec.widget = taken;
        rec.lastX = ev.x;
        rec.lastY = ev.y;
        rec.scroller = null;
        for (let a = taken.parent; a; a = a.parent) if (a.scrollable) { rec.scroller = a; break; }
        if (taken.scrollable) rec.scroller = null;
        owners.set(e.pointerId, rec);
        if (hovered) setHover(null, ev);
        if (host.setPointerCapture) { try { host.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ } }
        stop(e);
    }

    function steal(rec, ev) {
        const s = rec.scroller;
        const old = rec.widget;
        const cx = ev.x;
        const cy = ev.y;
        // The scroller starts its gesture at the original down point, then sees the current move.
        ev.x = ev.startX;
        ev.y = ev.startY;
        aim(ev, s);
        const took = s.onPointerDown(ev) !== false;
        ev.x = cx;
        ev.y = cy;
        if (!took) { rec.scroller = null; return; }
        aim(ev, old);
        old.onPointerCancel(ev);
        rec.widget = s;
        rec.stolen = true;
        rec.scroller = null;
    }

    function onMove(e) {
        const rec = owners.get(e.pointerId);
        if (!rec) {
            if ((e.pointerType || 'mouse') === 'mouse' && !(e.buttons | 0)) hover(e);
            return;
        }
        if (ownerGone(rec)) { cancelRec(rec); return; }
        const ev = rec.ev;
        fill(ev, e, host.getBoundingClientRect(), scale());
        if (!rec.strayed) {
            const slop = slopCss / scale();
            const ddx = ev.x - ev.startX;
            const ddy = ev.y - ev.startY;
            if (ddx * ddx + ddy * ddy > slop * slop) {
                rec.strayed = true;
                if (rec.scroller) steal(rec, ev);
            }
        }
        const w = rec.widget;
        aim(ev, w);
        w.onPointerMove(ev);
        stop(e);
    }

    function onUp(e) {
        const rec = owners.get(e.pointerId);
        if (!rec) return;
        if (ownerGone(rec)) { cancelRec(rec); return; }
        const ev = rec.ev;
        fill(ev, e, host.getBoundingClientRect(), scale());
        const w = rec.widget;
        aim(ev, w);
        w.onPointerUp(ev);
        if (!rec.strayed && !rec.stolen && !w.destroyed && w.contains(ev.lx, ev.ly)) {
            w.onTap(ev);
            if (onTap) onTap(w, ev);
        }
        finish(rec);
        stop(e);
    }

    function onCancel(e) {
        const rec = owners.get(e.pointerId);
        if (!rec) return;
        cancelRec(rec);
        stop(e);
    }

    function onLostCapture(e) {
        const rec = owners.get(e.pointerId);
        if (rec) cancelRec(rec);
    }

    function setHover(target, ev) {
        if (target !== hovered) {
            const prev = hovered;
            hovered = target;
            if (prev && !prev.destroyed) { aim(ev, prev); prev.onLeave(ev); }
            if (target) { aim(ev, target); target.onEnter(ev); }
        }
        if (onHover) onHover(target, ev);
    }

    function hover(e) {
        const r = root();
        if (!r) return;
        fill(hoverEv, e, host.getBoundingClientRect(), scale());
        const t = r.pick(hoverEv.x, hoverEv.y);
        setHover(t, hoverEv);
    }

    function onLeaveHost(e) {
        if ((e.pointerType || 'mouse') === 'mouse' && hovered) setHover(null, hoverEv);
    }

    function onWheel(e) {
        const r = root();
        if (!r) return;
        const rect = host.getBoundingClientRect();
        wheelEv.x = 0;
        wheelEv.y = 0;
        fill(wheelEv, { clientX: e.clientX, clientY: e.clientY, pointerId: 0, pointerType: 'mouse', shiftKey: e.shiftKey, ctrlKey: e.ctrlKey }, rect, scale());
        wheelEv.wheelY = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * rect.height : e.deltaY;
        for (let w = r.pick(wheelEv.x, wheelEv.y); w; w = w.parent) {
            aim(wheelEv, w);
            if (w.onWheel(wheelEv) === true) { stop(e); return; }
        }
    }

    function cancelAll() {
        for (const rec of [...owners.values()]) cancelRec(rec);
        if (hovered) setHover(null, hoverEv);
    }

    const onContext = (e) => { if (e.preventDefault) e.preventDefault(); };
    const onHidden = () => { if (doc && doc.hidden) cancelAll(); };

    const cap = { capture: true };
    const wheelOpts = { capture: true, passive: false };
    host.addEventListener('pointerdown', onDown, cap);
    host.addEventListener('pointermove', onMove, cap);
    host.addEventListener('pointerup', onUp, cap);
    host.addEventListener('pointercancel', onCancel, cap);
    host.addEventListener('lostpointercapture', onLostCapture, cap);
    host.addEventListener('pointerleave', onLeaveHost, cap);
    host.addEventListener('wheel', onWheel, wheelOpts);
    host.addEventListener('contextmenu', onContext, cap);
    if (win && win.addEventListener) win.addEventListener('blur', cancelAll);
    if (doc && doc.addEventListener) doc.addEventListener('visibilitychange', onHidden);

    return {
        cancelAll,
        /** Cancels every pointer owned by `widget` (it is hiding / closing). */
        release(widget) {
            for (const rec of [...owners.values()]) if (rec.widget === widget) cancelRec(rec);
            if (hovered === widget) setHover(null, hoverEv);
        },
        owned: (id) => (owners.has(id) ? owners.get(id).widget : null),
        count: () => owners.size,
        hovered: () => hovered,
        dispose() {
            cancelAll();
            host.removeEventListener('pointerdown', onDown, cap);
            host.removeEventListener('pointermove', onMove, cap);
            host.removeEventListener('pointerup', onUp, cap);
            host.removeEventListener('pointercancel', onCancel, cap);
            host.removeEventListener('lostpointercapture', onLostCapture, cap);
            host.removeEventListener('pointerleave', onLeaveHost, cap);
            host.removeEventListener('wheel', onWheel, wheelOpts);
            host.removeEventListener('contextmenu', onContext, cap);
            if (win && win.removeEventListener) win.removeEventListener('blur', cancelAll);
            if (doc && doc.removeEventListener) doc.removeEventListener('visibilitychange', onHidden);
        },
    };
}
