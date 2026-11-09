import { describe, it, expect, afterEach } from 'vitest';
import { Widget } from '../../../src/gui/core/widget.js';
import { tapSize } from '../../../src/gui/core/theme.js';
import { SHEET_MAX_W, SHEET_MARGIN, SHEET_MAX_HEIGHT } from '../../../src/gui/windows/frame.js';
import { makeHarness, flush, find, labelWith, buttonWith, tap, tapAt, allText, item } from './harness.js';

let t;
afterEach(() => { if (t) t.dispose(); t = null; });

const panel = (id) => t.windows.manager.get(id).panel;

describe('window manager', () => {
    it('keeps nothing open (and no scrim) until a window is asked for', () => {
        t = makeHarness();
        expect(t.windows.manager.isAnyOpen()).toBe(false);
        expect(t.gui.modal.isOpen).toBe(false);
    });

    it('opens a window from the HUD event and toggles it', () => {
        t = makeHarness();
        t.hudEvents.emit('openWindow', 'inventory');
        expect(t.windows.manager.get('inventory').isOpen()).toBe(true);
        expect(t.gui.modal.isOpen).toBe(true);
        t.hudEvents.emit('openWindow', 'inventory');
        expect(t.windows.manager.get('inventory').isOpen()).toBe(false);
        expect(t.gui.modal.isOpen).toBe(false);
        t.hudEvents.emit('openWindow', 'nonsense'); // unknown names are ignored
    });

    it('is exclusive: opening one closes the other', () => {
        t = makeHarness();
        const events = [];
        t.windows.manager.events.on('opened', (id) => events.push(['opened', id]));
        t.windows.manager.events.on('closed', (id) => events.push(['closed', id]));
        t.hudEvents.emit('openWindow', 'inventory');
        t.hudEvents.emit('openWindow', 'quests');
        expect(t.windows.manager.get('inventory').isOpen()).toBe(false);
        expect(t.windows.manager.get('quest-log').isOpen()).toBe(true);
        expect(t.gui.modal.count).toBe(1);
        expect(events).toEqual([['opened', 'inventory'], ['closed', 'inventory'], ['opened', 'quest-log']]);
    });

    it('is a sheet in the bottom right corner: SHEET_MAX_W (the native frame width minus the margins) wide on a phone and in a wide window', () => {
        t = makeHarness({ w: 800, h: 600 });
        t.windows.open('quests');
        t.gui.flush();
        const p = panel('quest-log');
        expect(p.w).toBe(SHEET_MAX_W); // a wide window: a vertical strip against the right edge, never a centred wide window
        expect(p.x + p.w).toBeCloseTo(800 - SHEET_MARGIN, 3);
        expect(p.bottom).toBeCloseTo(600 - SHEET_MARGIN, 3);
        expect(p.x).toBeGreaterThan(0);
        t.windows.closeAll();
        t.dispose();
        // A phone held upright (scale as the portrait rule gives it): the whole safe width minus the sheet margin, on the bottom edge.
        t = makeHarness({ w: 375, h: 812, scale: 1.04 });
        t.windows.open('quests');
        t.gui.flush();
        expect(panel('quest-log').w).toBe(SHEET_MAX_W); // the width of the native frame: a phone gets exactly the frame
        expect(panel('quest-log').bottom).toBeCloseTo(812 / 1.04 - SHEET_MARGIN, 3);
    });

    it('never grows taller than the sheet share of the usable height', () => {
        t = makeHarness({ w: 800, h: 400 });
        const many = Array.from({ length: 40 }, (_, i) => item({ objectId: 100 + i, templateId: 1 + (i % 10), name: `Item ${i}`, stackable: false }));
        t.state.inventory.setAll(many, {});
        t.windows.open('inventory');
        t.gui.flush();
        expect(panel('inventory').h).toBeLessThanOrEqual(Math.floor(SHEET_MAX_HEIGHT * 400 - SHEET_MARGIN));
    });

    it('closes on Escape, the close button and a tap on the scrim, but not on a tap inside the window', () => {
        t = makeHarness();
        const open = () => t.hudEvents.emit('openWindow', 'settings');
        open();
        t.doc.dispatch('keydown', { key: 'Enter' });
        expect(t.windows.manager.get('settings').isOpen()).toBe(true);
        t.doc.dispatch('keydown', { key: 'Escape' });
        expect(t.windows.manager.get('settings').isOpen()).toBe(false);

        open();
        const close = buttonWith(panel('settings'), '✕');
        tap(t, close);
        expect(t.windows.manager.get('settings').isOpen()).toBe(false);

        open();
        const p = panel('settings');
        tap(t, find(p, (w) => w.name === 'Label'), 0, 0); // a tap on text inside the window
        expect(t.windows.manager.get('settings').isOpen()).toBe(true);
        tapAt(t, 3, 3); // outside, on the scrim
        expect(t.windows.manager.get('settings').isOpen()).toBe(false);
    });

    it('the close button is a 40 CSS px target', () => {
        t = makeHarness({ w: 600, h: 400, scale: 0.5 });
        t.windows.open('settings');
        t.gui.flush();
        const close = buttonWith(panel('settings'), '✕');
        expect(close.w + 2 * close.hitPad).toBeGreaterThanOrEqual(39.9); // landscape: a fixed UI size (the reference phone's), only scaled with the layout
        expect(close.w).toBeGreaterThanOrEqual(Math.round(tapSize(0.5)));
    });

    it('a sheet has no Close bar; the header cross is the button, in any window shape', () => {
        t = makeHarness({ w: 360, h: 800 }); // scale 1: taps are made in UI px
        t.windows.open('quests');
        t.gui.flush();
        const sheet = panel('quest-log');
        expect(buttonWith(sheet, 'Close')).toBe(null);
        const cross = buttonWith(sheet, '✕');
        expect(cross.h).toBeGreaterThanOrEqual(40); // the touch target
        tap(t, cross);
        expect(t.windows.manager.get('quest-log').isOpen()).toBe(false);
        t.dispose();
        t = makeHarness({ w: 844, h: 390 });
        t.windows.open('quests');
        expect(buttonWith(panel('quest-log'), 'Close')).toBe(null);
    });

    it('closes everything on windows_close_requested and reset_done', () => {
        t = makeHarness();
        t.hudEvents.emit('openWindow', 'inventory');
        t.state.closeWindows();
        expect(t.windows.manager.isAnyOpen()).toBe(false);
        t.hudEvents.emit('openWindow', 'quests');
        t.state.beginSession(2);
        expect(t.windows.manager.isAnyOpen()).toBe(false);
        expect(t.gui.modal.isOpen).toBe(false);
    });

    it('opening a window releases a pointer held at that moment (the stick)', () => {
        t = makeHarness();
        const log = [];
        class Hold extends Widget { onPointerCancel() { log.push('cancel'); } }
        const hold = new Hold({ w: 100, h: 100, interactive: true });
        t.gui.layers.hud.add(hold);
        t.host.fire('pointerdown', { pointerId: 3, clientX: 10, clientY: 10 });
        t.hudEvents.emit('openWindow', 'inventory');
        expect(log).toEqual(['cancel']);
        // With the window up a press over the HUD lands on the scrim, never on the HUD widget.
        expect(t.gui.root.pick(10, 10)).not.toBe(hold);
    });

    it('hides a floating tooltip when the window that owned it closes', () => {
        t = makeHarness();
        let hidden = 0;
        const orig = t.gui.tooltips.hide.bind(t.gui.tooltips);
        t.gui.tooltips.hide = () => { hidden++; orig(); };
        t.hudEvents.emit('openWindow', 'inventory');
        const before = hidden;
        t.windows.closeAll();
        expect(hidden).toBeGreaterThan(before);
    });

    it('destroys what a closed window built, one microtask later', async () => {
        t = makeHarness();
        t.windows.open('inventory');
        const p = panel('inventory');
        const title = find(p, (w) => w.text === 'Inventory');
        t.windows.closeAll();
        expect(p.destroyed).toBe(false); // never inside the event that closed it
        await flush();
        expect(p.destroyed).toBe(true);
        expect(title.destroyed).toBe(true);
    });

    it('builds again at the new size when the window is resized (a rotation)', () => {
        t = makeHarness({ w: 800, h: 600 });
        t.windows.open('quests');
        t.gui.flush();
        expect(panel('quest-log').w).toBe(SHEET_MAX_W);
        t.resize(375, 812, 1.04);
        expect(t.windows.manager.get('quest-log').isOpen()).toBe(true);
        expect(panel('quest-log').w).toBe(SHEET_MAX_W); // upright: the frame's width, the same as in a wide window
        expect(allText(panel('quest-log'))).toContain('Quest Log');
        t.resize(812, 375, 0.9);
        expect(panel('quest-log').w).toBe(SHEET_MAX_W); // turned: the strip against the right edge again
    });

    it('opening an open window rebuilds it with the current model (the merchant refresh)', () => {
        t = makeHarness();
        t.state.shop.setData({ merchantId: -1, npcName: 'Brom', gold: 5, items: [] });
        expect(labelWith(panel('shop'), 'Your gold: 5')).toBeTruthy();
        t.state.shop.setData({ merchantId: -1, npcName: 'Brom', gold: 9, items: [] });
        expect(labelWith(panel('shop'), 'Your gold: 9')).toBeTruthy();
        expect(t.gui.modal.count).toBe(1);
    });
});
