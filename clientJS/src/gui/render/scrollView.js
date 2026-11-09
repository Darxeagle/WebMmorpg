// ScrollView: a vertical list of widgets clipped to a rectangle, scrolled by dragging (touch or mouse), the mouse wheel and momentum.
//
//   const sv = new ScrollView({ w: 240, h: 180, gap: 4, padding: 4, align: 'stretch', scrollbar: false });
//   sv.addItem(widget) / sv.addItems([...]) / sv.clearItems(destroy)    items are normal widgets, laid out in a column (Flow options as given)
//   sv.content                  the Flow that holds the items (add to it directly if you prefer)
//   sv.offset / sv.maxOffset    scroll position and range (UI px);   sv.scrollTo(y) / sv.scrollBy(dy) / sv.scrollToItem(widget)
//   sv.momentum = false         disables fling after a drag (default on)
//   scrollbar: true            a thin track + thumb along the right edge (inside `w`), shown only while the content overflows; the caller keeps
//                              its items clear of the last SCROLLBAR_W UI px
// Items stay interactive: a press on an item goes to the item, and when the pointer then moves beyond the tap slop the ScrollView takes the
// drag over (Pointers' scroll steal), so rows can be tapped AND the list dragged from a row. A wheel over the list scrolls it when it overflows
// (otherwise the wheel passes on, e.g. to the world zoom).
// Clip: a stencil mask on a plain rectangle, enabled only while the content overflows; rows entirely outside are not drawn at all.

import { Graphics } from '../../render/pixiDeps.js';
import { Widget, Flow } from '../core/widget.js';
import { ScrollState } from '../core/scroll.js';
import { ctx } from '../core/context.js';
import { palette } from '../core/theme.js';
import { Rect } from './rect.js';

export const SCROLLBAR_W = 5;
const THUMB_MIN = 18;

export class ScrollView extends Widget {
    constructor(o = {}) {
        super({ ...o, interactive: true });
        this.scrollable = true;
        this.clipChildren = true;
        this.momentum = o.momentum !== false;
        this.state = new ScrollState();
        this.content = new Flow({ dir: 'column', gap: o.gap || 0, padding: o.padding || 0, align: o.align || 'stretch', w: this.w });
        this.add(this.content);
        this._mask = new Graphics();
        this.node.addChild(this._mask);
        this._maskOn = false;
        this._maskW = -1;
        this._maskH = -1;
        this._lastY = 0;
        this._lastT = 0;
        this._moveT = 0;
        this._dragging = false;
        this._culled = 0;
        this.track = null;
        this.thumb = null;
        if (o.scrollbar) {
            this.track = new Rect({ w: SCROLLBAR_W, h: 1, color: palette.borderFaint, alpha: 0.7, visible: false });
            this.thumb = new Rect({ w: SCROLLBAR_W, h: 1, color: palette.border, visible: false });
            this.add(this.track, this.thumb);
        }
    }

    get offset() { return this.state.offset; }
    get maxOffset() { return this.state.max; }

    addItem(w) {
        this.content.add(w);
        return w;
    }

    addItems(list) {
        for (const w of list) this.content.add(w);
        return this;
    }

    clearItems(destroy = true) {
        this.content.removeAll(destroy);
        this.state.scrollTo(0);
        this._apply();
    }

    scrollTo(y) {
        if (this.state.scrollTo(y)) this._apply();
        return this;
    }

    scrollBy(dy) {
        return this.scrollTo(this.state.offset + dy);
    }

    /** Scrolls so that `widget` (a direct item) is fully visible, with the least movement. */
    scrollToItem(widget) {
        const top = widget.y + this.content.y + this.state.offset; // item top in content space
        if (top < this.state.offset) this.scrollTo(top);
        else if (top + widget.h > this.state.offset + this.h) this.scrollTo(top + widget.h - this.h);
        return this;
    }

    // ---- layout -------------------------------------------------------------------------------------------------------------------------

    onResize() {
        if (this.content.w !== this.w) { this.content.w = this.w; this.content.onResize(); }
    }

    onArrange() {
        // The content Flow is arranged by its own pass; here only its position (scroll) and the clip.
        this.state.setMax(this.content.h - this.h);
        this._apply();
    }

    _apply() {
        const st = this.state;
        this.content.place(0, -st.offset, this.w, this.content.h);
        this._updateMask();
        this._cull();
        this._updateBar();
        this._markDirty();
    }

    _updateBar() {
        if (!this.thumb) return;
        const st = this.state;
        const show = st.max > 0 && this.h > 0;
        this.track.visible = show;
        this.thumb.visible = show;
        if (!show) return;
        const x = this.w - SCROLLBAR_W;
        const th = Math.max(THUMB_MIN, Math.round(this.h * this.h / (this.h + st.max)));
        const y = Math.round((this.h - th) * (st.offset / st.max));
        this.track.place(x, 0, SCROLLBAR_W, this.h);
        this.thumb.place(x, y, SCROLLBAR_W, th);
    }

    _updateMask() {
        const need = this.state.max > 0;
        if (need && (this._maskW !== this.w || this._maskH !== this.h)) {
            this._maskW = this.w;
            this._maskH = this.h;
            this._mask.clear().rect(0, 0, this.w, this.h).fill(0xffffff);
        }
        if (need !== this._maskOn) {
            this._maskOn = need;
            this.node.mask = need ? this._mask : null;
            // The mask is a child of the node: once it stops masking, an old rectangle left in it would be drawn as a plain white box.
            if (!need) { this._mask.clear(); this._maskW = -1; this._maskH = -1; }
        }
    }

    /** Rows entirely outside the view are not drawn (assigned only on a change, so scrolling inside the list costs nothing here). */
    _cull() {
        const kids = this.content.children;
        const top = this.state.offset;
        const bottom = top + this.h;
        for (let i = 0; i < kids.length; i++) {
            const k = kids[i];
            const inView = !this._maskOn || (k.y + k.h > top && k.y < bottom);
            if (k.node.renderable !== inView) k.node.renderable = inView;
        }
    }

    // ---- pointer ------------------------------------------------------------------------------------------------------------------------

    onPointerDown(e) {
        this.state.beginDrag();
        this._dragging = true;
        this._lastY = e.y;
        this._lastT = e.time;
        this._moveT = e.time;
        return true;
    }

    onPointerMove(e) {
        if (!this._dragging) return;
        const dy = e.y - this._lastY;
        const dt = e.time - this._lastT;
        this._lastY = e.y;
        this._lastT = e.time;
        this._moveT = e.time;
        if (this.state.drag(-dy, dt)) this._apply();
    }

    onPointerUp(e) {
        if (!this._dragging) return;
        this._dragging = false;
        this.state.release(e.time - this._moveT);
        if (!this.momentum) this.state.velocity = 0;
        if (this.state.moving) this.requestUpdate();
    }

    onPointerCancel(e) {
        if (!this._dragging) return;
        this._dragging = false;
        this.state.release(0);
        if (!this.momentum) this.state.velocity = 0;
        if (this.state.moving) this.requestUpdate();
    }

    onWheel(e) {
        if (this.state.max <= 0) return false;
        this.scrollBy(e.wheelY / (ctx.uiScale || 1));
        return true;
    }

    onUpdate(dtMs) {
        if (this.state.step(dtMs)) this._apply();
        return this.state.moving;
    }

    onDestroy() {
        this.node.mask = null;
        this._mask.destroy();
    }
}
