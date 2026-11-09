// HeadRow: a left label with fixed widgets on its right. One line by default (the target frame, the status pill); `lines` lets the label wrap to the room left.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Texture } from '../../../src/render/pixiDeps.js';
import { Widget } from '../../../src/gui/core/widget.js';
import { Label } from '../../../src/gui/render/label.js';
import { FramePanel, HeadRow } from '../../../src/gui/hud/framePanel.js';
import { makeEnv } from '../helpers.js';

let env;
beforeEach(() => {
    env = makeEnv();
    // The shared fake sets every text on one line; this one wraps at the max width (6 UI px a character, 14 high a line, capped at maxLines).
    env.registry.acquireText = (text, _style, _scale, _res, maxW = 0, maxLines = 0) => {
        const full = String(text).length * 6;
        const lines = maxW > 0 ? Math.min(maxLines > 0 ? maxLines : Infinity, Math.max(1, Math.ceil(full / maxW))) : 1;
        return { text, texture: Texture.EMPTY, tw: maxW > 0 ? Math.min(full, maxW) : full, th: 14 * lines, padX: 1, padY: 1, refs: 0 };
    };
});
afterEach(() => env.dispose());

function row(opts) {
    const label = new Label({ text: 'x'.repeat(60) }); // 360 UI px of text
    const right = new Widget({ w: 40, h: 20 });
    const head = new HeadRow({ left: label, right: [right], gap: 6, ...opts });
    head.place(0, 0, 200, 0);
    head.layoutTree(); // measure, arrange (the label learns its room), then measure the settled sizes
    head.layoutTree();
    return { head, label, right };
}

describe('HeadRow', () => {
    it('keeps the label on one line by default: cut at the room left of the right widgets', () => {
        const { head, label, right } = row({});
        expect(label.maxLines).toBe(1);
        expect(label.w).toBe(200 - 40 - 6);
        expect(label.h).toBe(14);
        expect(head.h).toBe(20); // the taller of the label and the right widget
        expect(right.x).toBe(160);
    });

    it('with `lines` the label wraps to that room, and the row is as tall as the wrapped text', () => {
        const { head, label, right } = row({ lines: 2 });
        expect(label.maxLines).toBe(2);
        expect(label.w).toBe(200 - 40 - 6);
        expect(label.h).toBe(28);
        expect(head.h).toBe(28);
        expect(label.y).toBe(0);
        expect(right.y).toBe(4); // centred on the row
    });

    it('a FramePanel holding it takes the wrapped height plus its padding', () => {
        const panel = new FramePanel({ w: 216, padding: 8, gap: 0 });
        const label = new Label({ text: 'x'.repeat(60) });
        const head = new HeadRow({ left: label, right: [new Widget({ w: 40, h: 20 })], gap: 6, lines: 2 });
        panel.col.add(head);
        panel.layoutTree();
        panel.layoutTree();
        expect(head.w).toBe(200);
        expect(panel.h).toBe(8 + 28 + 8);
    });
});
