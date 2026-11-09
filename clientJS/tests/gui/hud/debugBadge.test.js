import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDebugBadge, badgeText } from '../../../src/gui/hud/debugBadge.js';
import { createPerfOverlay } from '../../../src/gui/hud/perfOverlay.js';
import { record, resetForTests, isGuiBadge } from '../../../src/perf/errorLog.js';
import { makeHudEnv } from './hudEnv.js';

let env;
beforeEach(() => { resetForTests(); env = makeHudEnv({ w: 800, h: 600 }); });
afterEach(() => env.dispose());

describe('badgeText', () => {
    it('is empty without errors, !N up to 99 and !99+ beyond', () => {
        expect([badgeText(0), badgeText(1), badgeText(99), badgeText(100)]).toEqual(['', '!1', '!99', '!99+']);
    });
});

describe('debug badge (gui)', () => {
    it('is hidden until an error was collected, then shows the count; a tap asks for the DOM panel', () => {
        let opened = 0;
        const b = createDebugBadge({ layer: env.gui.layers.overlay, open: () => { opened++; } });
        env.frame();
        expect(b.widget.visible).toBe(false);
        expect(env.gui.root.pick(10, 10)).toBe(null);
        record('error', 'boom');
        record('error', 'boom 2');
        env.frame();
        expect(b.widget.visible).toBe(true);
        expect(b.widget.label.text).toBe('!2');
        // top-left corner of the safe area, 4 px in
        expect(b.widget.x).toBe(4);
        expect(b.widget.y).toBe(4);
        const hit = env.gui.root.pick(b.widget.x + 5, b.widget.y + 5);
        expect(hit).toBe(b.widget);
        hit.onTap();
        expect(opened).toBe(1);
    });

    it('owns the badge while it exists (the DOM badge stays hidden) and gives it back on dispose', () => {
        expect(isGuiBadge()).toBe(false);
        const b = createDebugBadge({ layer: env.gui.layers.overlay });
        expect(isGuiBadge()).toBe(true);
        b.dispose();
        expect(isGuiBadge()).toBe(false);
    });
});

describe('perf overlay (gui)', () => {
    it('does nothing when perf is off', () => {
        const o = createPerfOverlay({ layer: env.gui.layers.overlay, perf: { enabled: false } });
        expect(o.widget).toBe(null);
        o.setVisible(true);
        o.dispose();
    });

    it('shows perf.lines() while visible and hides again', () => {
        const lines = ['fps 60  frame 16.7', 'tex 10 MiB', 'boot 20  first-draw 900'];
        const o = createPerfOverlay({ layer: env.gui.layers.overlay, perf: { enabled: true, lines: () => lines } });
        o.setVisible(true);
        env.frame();
        expect(o.widget.visible).toBe(true);
        const texts = o.widget.col.children.filter((c) => c.visible).map((c) => c.text);
        expect(texts).toEqual(lines);
        o.setVisible(false);
        env.frame();
        expect(o.widget.visible).toBe(false);
        o.dispose();
    });
});
