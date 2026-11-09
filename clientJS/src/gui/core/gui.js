// Gui: the in-canvas interface (D21). One Gui per canvas, mounted on `renderer.gui` (a Pixi Container drawn after the world, in UI px).
//
//   const gui = createGui({ renderer, viewport });         // after the renderer exists (startWorld); host defaults to renderer.parent
//   every frame:  gui.update(dtMs);  renderer.render(drawList);        // update = layout flush + per-frame widgets (cooldowns, toasts, momentum)
//   gui.dispose();
//
//   gui.root                  the full-window Widget (UI px, (0, 0) = window top-left)
//   gui.layers                { hud, windows, modal, overlay }: full-window groups in draw order (HUD pieces, windows, modal scrim + dialogs,
//                             tooltips + toasts). Mount your widgets in the right one; `anchor: '...', to: 'safe'` keeps them inside the safe area.
//   gui.size                  { uiW, uiH, scale, safe: {l, t, r, b} }  live (renderer.guiSize()); gui.safeRect = {x, y, w, h} the safe area in UI px
//   gui.header                { y, h, l, r } in UI px: the band Telegram's own header buttons cover (y = its top, h = its height, l / r = the room the Close
//                             button and the menu take at each end); h = 0 when the page is not under a header. The portrait HUD puts its status strip there
//   gui.uiScale               CSS px per UI px;  gui.resolution  device px per CSS px
//   gui.portrait              the window is held upright: the portrait layouts apply (switches live on rotation / resize, 'resize' fires)
//   gui.pointers              the pointer router (core/pointers.js);   gui.focus  the keyboard holder (core/focus.js; isTyping())
//   gui.tooltips              TooltipManager: any widget with `widget.tooltip = () => content` gets hover / tap tooltips
//   gui.modal                 open(widget, opts) / close(widget) / closeTop() / closeAll() / isOpen / count / top
//                             opts: { dismissOnScrim = true, dismissOnEscape = true, onClose, center = true, destroyOnClose = false }
//                             A scrim (dim, full window, swallows every pointer) goes under the dialog; while one is open nothing below it - HUD or
//                             world - gets a pointer. Opening cancels every pointer held at that moment (a stick held by a finger is released).
//   gui.toast(text, { kind: 'error'|'info', ms })    gui.notice(text)    short messages / the centred pill (render/toast.js)
//   gui.events                Emitter: 'resize' (size), 'modal' (isOpen, count), 'toast' (text, kind)
//   gui.resize()              re-reads the viewport / renderer metrics (called for you on viewport changes and renderer 'resize')
//   gui.setActive(bool)       hide / show the whole gui (login screens): hidden = nothing drawn, no pointer taken
//   gui.requestLayout() / markDirty() / activate(widget)       used by Widget; call markDirty() after you change a node by hand
//
// Texture rule: text and panel textures are made for the current uiScale x resolution; when those change the gui re-fetches them (Widget.onRescale)
// and re-lays out. Nothing allocates per frame in steady state.

import { Emitter } from '../../core/emitter.js';
import { safeInsets, headerBand } from '../../net/telegramEnv.js';
import { isPortrait } from '../../core/uiScale.js';
import { Widget, setNodeFactory } from './widget.js';
import { ctx, resetContext } from './context.js';
import { safeRect } from './layout.js';
import { createPointers } from './pointers.js';
import { createFocus } from './focus.js';
import { palette, alpha } from './theme.js';
import { Rect } from '../render/rect.js';
import { PanelTextures } from '../render/panelTextures.js';
import { ToastLayer, DEFAULT_MS } from '../render/toast.js';
import { TooltipManager } from '../render/tooltip.js';

/** The dim full-window layer under a modal dialog: swallows pointers, a tap dismisses when asked to. */
class Scrim extends Rect {
    constructor(onDismiss) {
        super({ color: palette.scrim, alpha: alpha.scrim, interactive: true, name: 'Scrim' });
        this.setAnchor('fill');
        this._dismiss = onDismiss;
    }

    onTap() {
        if (this._dismiss) this._dismiss();
    }
}

/** Options: renderer (required), viewport (ui/viewport.js createViewport() result), host (the element to listen on; default renderer.parent), win / doc / pointerHost / panels for tests. */
export function createGui({ renderer, viewport = null, host = null, win = globalThis.window, doc = globalThis.document, pointerHost = null, panels = null } = {}) {
    const events = new Emitter();
    const restoreFactory = setNodeFactory(() => new renderer.gui.constructor());
    ctx.gui = null;
    ctx.renderer = renderer;
    ctx.registry = renderer.registry;
    ctx.panels = panels || new PanelTextures();
    ctx.resolution = renderer.resolution || 1;

    const size = renderer.guiSize();
    const safe = { x: 0, y: 0, w: 0, h: 0 };
    const header = { y: 0, h: 0, l: 0, r: 0 };
    const active = [];
    let layoutDirty = true;
    let disposed = false;
    let rescaleKey = '';
    let activeFlag = true;

    const gui = {
        renderer,
        size,
        safeRect: safe,
        header,
        events,
        root: null,
        layers: null,
        pointers: null,
        focus: createFocus({ doc }),
        tooltips: null,
        toasts: null,
        modal: null,
        get uiScale() { return size.scale; },
        /** True while the window is held upright (core/uiScale.js isPortrait): the HUD and the windows use their portrait layouts. */
        get portrait() { return ctx.portrait; },
        get resolution() { return renderer.resolution || 1; },
        get active() { return activeFlag; },

        requestLayout() {
            layoutDirty = true;
            renderer.markGuiDirty();
        },

        markDirty() {
            renderer.markGuiDirty();
        },

        activate(w) {
            active.push(w);
        },

        /** Layout pass if something asked for one. */
        flush() {
            if (!layoutDirty) return;
            layoutDirty = false;
            gui.root.layoutTree();
            renderer.markGuiDirty();
        },

        /** One frame: layout flush, then every widget on the active list (a widget leaves it by returning false). */
        update(dtMs) {
            if (disposed) return;
            gui.flush();
            for (let i = active.length - 1; i >= 0; i--) {
                const w = active[i];
                const keep = !w.destroyed && w.onUpdate(dtMs) === true;
                if (!keep) {
                    w._updating = false;
                    active[i] = active[active.length - 1];
                    active.pop();
                }
            }
            gui.flush();
        },

        /** Re-reads the viewport (uiScale, frozen height) and the Telegram safe area, then re-lays out. */
        resize() {
            if (disposed) return;
            const vp = viewport ? viewport.current() : null;
            const ins = safeInsets(win && win.__tgSafeArea);
            renderer.setGuiMetrics(vp ? (vp.guiScale ?? vp.scale) : 0, { l: ins.left, t: ins.top, r: ins.right, b: ins.bottom });
            ctx.uiScale = size.scale;
            // One source of truth: the viewport's flag (computed from the CSS window size, with the soft-keyboard height freeze applied);
            // a harness without a viewport derives it from the gui's own size.
            ctx.portrait = vp && typeof vp.portrait === 'boolean' ? vp.portrait : isPortrait(size.uiW, size.uiH);
            ctx.resolution = renderer.resolution || 1;
            safeRect(size, safe);
            const band = headerBand(win);
            header.y = band.top / size.scale;
            header.h = band.height / size.scale;
            header.l = band.left / size.scale;
            header.r = band.right / size.scale;
            gui.root.place(0, 0, size.uiW, size.uiH);
            // Textures made for another scale / resolution (or dropped by the text cache) are fetched again; the sizes they produce re-layout.
            ctx.panels.setScale(size.scale, ctx.resolution);
            const key = `${Math.round(size.scale * 20)}|${ctx.resolution}|${renderer.registry.textEpoch}`;
            if (key !== rescaleKey) {
                rescaleKey = key;
                ctx.rescaleEpoch++;
                gui.root.rescaleTree();
            }
            layoutDirty = true;
            renderer.markGuiDirty();
            events.emit('resize', size);
        },

        /** Drops every panel texture and re-fetches all textures of the tree (the renderer asks for it before it tries a gui that failed to draw again). */
        refreshTextures() {
            if (disposed) return;
            if (ctx.panels.clear) ctx.panels.clear();
            ctx.rescaleEpoch++;
            gui.root.rescaleTree();
            layoutDirty = true;
            renderer.markGuiDirty();
        },

        setActive(on) {
            activeFlag = Boolean(on);
            gui.root.visible = activeFlag;
            if (!activeFlag) gui.pointers && gui.pointers.cancelAll();
        },

        toast(text, opts = {}) {
            const kind = opts.kind || 'error';
            gui.toasts.show(String(text), opts.ms || DEFAULT_MS, kind);
            events.emit('toast', text, kind);
        },

        notice(text) {
            gui.toasts.setNotice(text ? String(text) : '');
        },

        dispose() {
            if (disposed) return;
            disposed = true;
            for (const off of offs) off();
            offs.length = 0;
            if (gui.pointers) gui.pointers.dispose();
            gui.focus.dispose();
            renderer.gui.removeChild(gui.root.node);
            gui.root.destroy();
            ctx.panels.destroy();
            resetContext();
            setNodeFactory(restoreFactory);
            active.length = 0;
        },
    };
    ctx.gui = gui;

    // ---- tree ----------------------------------------------------------------------------------------------------------------------
    const root = new Widget({ name: 'root' });
    gui.root = root;
    renderer.gui.addChild(root.node);
    root._setAttached(true);
    const layer = (name) => {
        const l = new Widget({ name }).setAnchor('fill');
        root.add(l);
        return l;
    };
    gui.layers = { hud: layer('hud'), windows: layer('windows'), modal: layer('modal'), overlay: layer('overlay') };
    gui.toasts = new ToastLayer();
    gui.layers.overlay.add(gui.toasts);
    gui.tooltips = new TooltipManager(gui.layers.overlay);

    // ---- modal stack ---------------------------------------------------------------------------------------------------------------
    /** @type {{widget: Widget, scrim: Scrim, opts: object}[]} */
    const stack = [];
    function closeEntry(entry) {
        const i = stack.indexOf(entry);
        if (i < 0) return;
        stack.splice(i, 1);
        gui.layers.modal.remove(entry.scrim, true);
        gui.layers.modal.remove(entry.widget, Boolean(entry.opts.destroyOnClose));
        if (gui.pointers) gui.pointers.release(entry.widget);
        if (entry.opts.onClose) entry.opts.onClose(entry.widget);
        events.emit('modal', stack.length > 0, stack.length);
    }
    gui.modal = {
        open(widget, opts = {}) {
            const o = { dismissOnScrim: true, dismissOnEscape: true, center: true, destroyOnClose: false, ...opts };
            let entry = null;
            const scrim = new Scrim(() => { if (o.dismissOnScrim) closeEntry(entry); });
            entry = { widget, scrim, opts: o };
            if (o.center) widget.setAnchor('center');
            gui.layers.modal.add(scrim, widget);
            stack.push(entry);
            gui.tooltips.hide();
            if (gui.pointers) gui.pointers.cancelAll();
            events.emit('modal', true, stack.length);
            return widget;
        },
        close(widget) {
            const e = stack.find((x) => x.widget === widget);
            if (e) closeEntry(e);
        },
        closeTop() {
            if (stack.length) closeEntry(stack[stack.length - 1]);
        },
        closeAll() {
            while (stack.length) closeEntry(stack[stack.length - 1]);
        },
        get isOpen() { return stack.length > 0; },
        get count() { return stack.length; },
        get top() { return stack.length ? stack[stack.length - 1].widget : null; },
    };

    // ---- input ---------------------------------------------------------------------------------------------------------------------
    const offs = [];
    const inputHost = pointerHost || host || renderer.parent;
    if (inputHost) {
        gui.pointers = createPointers({
            host: inputHost,
            root: () => (activeFlag ? root : null),
            scale: () => size.scale,
            onHover: (t, e) => gui.tooltips.hover(t, e),
            onTap: (w, e) => gui.tooltips.tapped(w, e),
            win,
            doc,
        });
    }
    // Escape closes the top modal unless a field holds the keyboard (the focus holder sees Escape first).
    const onKey = (e) => {
        if (e.key !== 'Escape' || gui.focus.isTyping() || !stack.length) return;
        const top = stack[stack.length - 1];
        if (top.opts.dismissOnEscape) { closeEntry(top); e.preventDefault(); }
    };
    if (doc && doc.addEventListener) {
        doc.addEventListener('keydown', onKey);
        offs.push(() => doc.removeEventListener('keydown', onKey));
    }
    offs.push(renderer.on('resize', () => gui.resize()));
    offs.push(renderer.on('predraw', () => gui.flush()));
    renderer.onGuiRetry = () => gui.refreshTextures();
    offs.push(() => { renderer.onGuiRetry = null; });
    if (viewport && viewport.subscribe) offs.push(viewport.subscribe(() => gui.resize()));

    gui.resize();
    gui.flush();
    return gui;
}
