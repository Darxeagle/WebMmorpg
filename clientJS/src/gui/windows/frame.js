// The window manager of the gui windows (port of ui/windows/modalManager.js onto gui.modal): exclusive modal windows with a title bar, a close
// button and a body that scrolls when it does not fit.
//
//   const manager = createWindowManager({ gui });
//   const win = manager.createWindow({ id: 'shop', title: 'Merchant', build, onOpen, onClose });
//       build(win, innerW, availH) -> Widget   the body: a Flow (height follows the content) or a widget with its own h. `innerW` is the width it
//                                              may use, `availH` the height left in the window; a body taller than that is wrapped in a ScrollView
//                                              (a window that scrolls inside itself, like the inventory, builds a body no taller than availH).
//   There is ONE layout, the vertical one, in every window shape: a SHEET, a column at most SHEET_MAX_W wide (the whole width of a phone held upright)
//                   anchored to the bottom RIGHT corner, where the thumb is (in a landscape window it is a vertical strip against the right edge and
//                   the world stays visible beside it). Its height is the content's up to SHEET_MAX_HEIGHT (a body that fills the sheet itself, like
//                   the inventory, builds to `availH`). Closing: the header's cross, a tap outside, Escape (no Close bar, owner decision).
//                   The manager rebuilds the open window when the gui resizes, so a rotation re-lays it out live.
//   win.open()      opens it (closing every other window; opening an open window rebuilds it)     win.close()  win.toggle()  win.isOpen()
//   win.rebuild()   builds the body again at the current size (a model changed): the scroll position is kept
//   win.setTitle(text)    win.panel / win.content / win.scrollView   the live widgets (null while closed)
//   manager.closeAll()  manager.isAnyOpen()  manager.get(id)  manager.events  Emitter: 'opened'(id), 'closed'(id)
//
// Exclusivity, the scrim, Escape, a tap outside and "opening cancels held pointers" (a stick held by a finger is released) come from gui.modal.
// A window is BUILT when it opens and dropped when it closes: nothing is kept alive (or updated) for a closed window. Widgets that are thrown
// away are destroyed one microtask later, never inside the pointer event that made them obsolete (a Button closing its own window).

import { Emitter } from '../../core/emitter.js';
import { GUI_FRAME_W } from '../../core/uiScale.js';
import { Panel } from '../render/panel.js';
import { Label } from '../render/label.js';
import { Rect } from '../render/rect.js';
import { Button } from '../render/button.js';
import { ScrollView } from '../render/scrollView.js';
import { palette, textStyle, metrics, tapSize } from '../core/theme.js';

/** The padding and screen margin of the small centred dialogs (confirm.js); a sheet uses PAD_X_SHEET. */
export const PAD_X = 14;
export const MARGIN = 12;
/** The side padding of a sheet (the column is narrow: every px goes to the content). */
export const PAD_X_SHEET = 10;
export const PAD_TOP = 10;
export const PAD_BOTTOM = 14;
/** The gap kept around a sheet, the share of the safe height it may use at most, and the widest it gets (UI px; a wide window leaves the rest to the world). */
export const SHEET_MARGIN = 6;
export const SHEET_MAX_HEIGHT = 0.94;
/** The width of the native frame minus the margins: a sheet is the same picture on a phone and in a wide window of the same height. */
export const SHEET_MAX_W = GUI_FRAME_W - 2 * SHEET_MARGIN;
const TITLE_STYLE = textStyle({ size: metrics.fsTitle, color: palette.gold, bold: true });

export function createWindowManager({ gui }) {
    const events = new Emitter();
    const windows = new Map();
    const bin = [];
    let binQueued = false;

    function flushBin() {
        binQueued = false;
        while (bin.length) bin.pop().destroy();
    }

    /** Destroys `widget` a microtask from now (see the header). */
    function scrap(widget) {
        if (!widget) return;
        bin.push(widget);
        if (!binQueued) {
            binQueued = true;
            Promise.resolve().then(flushBin);
        }
    }

    function createWindow({ id, title = '', build, onOpen = null, onClose = null }) {
        let open = false;
        let panel = null;
        let content = null;
        let scrollView = null;
        let titleLabel = null;
        let titleText = title;

        const win = {
            id,
            get panel() { return panel; },
            get content() { return content; },
            get scrollView() { return scrollView; },
            isOpen: () => open,

            setTitle(t) {
                titleText = String(t ?? '');
                if (titleLabel) titleLabel.setText(titleText);
            },

            open() {
                if (open) {
                    fill();
                    return;
                }
                for (const other of windows.values()) if (other !== win && other.isOpen()) other.close();
                open = true;
                panel = new Panel({ style: 'window', w: 100, h: 100, blocks: true });
                panel.setAnchor('center', { to: 'safe' });
                try {
                    if (onOpen) onOpen();
                    fill();
                } catch (e) {
                    open = false;
                    scrap(panel);
                    panel = content = scrollView = titleLabel = null;
                    throw e;
                }
                gui.modal.open(panel, { center: false, onClose: handleClosed });
                events.emit('opened', id);
            },

            close() {
                if (open && panel) gui.modal.close(panel);
            },

            toggle() {
                if (open) win.close();
                else win.open();
            },

            rebuild() {
                if (open) fill();
            },
        };

        /** (Re)builds the title bar and the body inside the live panel and sizes the panel to them. */
        function fill() {
            const safe = gui.safeRect;
            // One layout for every window shape: a column no wider than SHEET_MAX_W against the right edge (in a portrait window that is the whole width).
            const w = Math.max(200, Math.min(SHEET_MAX_W, safe.w - SHEET_MARGIN * 2));
            const maxH = Math.max(120, Math.floor(SHEET_MAX_HEIGHT * safe.h - SHEET_MARGIN));
            panel.setAnchor({ h: 'right', v: 'bottom', to: 'safe', dx: SHEET_MARGIN, dy: SHEET_MARGIN });
            const padX = PAD_X_SHEET;
            const innerW = w - padX * 2;
            const tap = Math.round(tapSize());
            const headH = tap + 8;
            const availH = maxH - headH - 1 - PAD_TOP - PAD_BOTTOM;
            const keepOffset = scrollView ? scrollView.offset : 0;

            for (const c of panel.children.slice()) {
                panel.remove(c);
                scrap(c);
            }
            titleLabel = new Label({ text: titleText, style: TITLE_STYLE, x: padX, y: 0, w: w - padX - tap - 16, h: headH, valign: 'middle', fitMin: 12 });
            const close = new Button({ text: '✕', w: tap, h: tap, x: w - 6 - tap, y: 4, onTap: () => win.close() });
            const line = new Rect({ x: 1, y: headH, w: w - 2, h: 1, color: palette.borderDim });
            panel.add(titleLabel, close, line);

            content = build(win, innerW, availH);
            content.layoutTree();
            const bodyY = headH + 1 + PAD_TOP;
            let bodyH = content.h;
            scrollView = null;
            if (content.h > availH) {
                bodyH = availH;
                scrollView = new ScrollView({ w: innerW, h: availH, x: padX, y: bodyY });
                scrollView.addItem(content);
                scrollView.state.setMax(content.h - availH);
                scrollView.scrollTo(keepOffset);
                panel.add(scrollView);
            } else {
                content.setPos(padX, bodyY);
                panel.add(content);
            }
            panel.setSize(w, bodyY + bodyH + PAD_BOTTOM);
        }

        function handleClosed() {
            if (!open) return;
            open = false;
            const p = panel;
            panel = content = scrollView = titleLabel = null;
            scrap(p);
            gui.tooltips.hide();
            if (onClose) onClose();
            events.emit('closed', id);
        }

        windows.set(id, win);
        return win;
    }

    const offResize = gui.events.on('resize', () => {
        for (const w of windows.values()) if (w.isOpen()) w.rebuild();
    });

    return {
        events,
        createWindow,
        scrap,
        get: (id) => windows.get(id) || null,
        isAnyOpen: () => [...windows.values()].some((w) => w.isOpen()),
        closeAll() {
            for (const w of windows.values()) w.close();
        },
        dispose() {
            offResize();
            for (const w of windows.values()) w.close();
            windows.clear();
            flushBin();
        },
    };
}
