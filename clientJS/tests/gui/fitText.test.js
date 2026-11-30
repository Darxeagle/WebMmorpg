// Text that must stay inside a box of fixed size: a word is never broken in the middle, the font shrinks to fit (down to a floor), and only then an
// over-wide word is cut with an ellipsis. Covers the pure helpers (textWrap.js), the text cache (`fitMin` of acquireText), the Label option, the
// fixed-size Button (a round "More", a menu button) and the hotbar Slot (name and level / cost line).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A canvas whose text is 0.6 x the font size wide per character (so a smaller font really is narrower) and draws nothing.
vi.mock('../../src/core/canvas.js', () => {
    const ctx = () => new Proxy({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }, {
        get(target, key, self) {
            if (key === 'measureText') return (s) => ({ width: String(s).length * Number(/(\d+(?:\.\d+)?)px/.exec(target.font || '10px')[1]) * 0.6 });
            return key in target ? target[key] : () => {};
        },
        set: (target, key, value) => { target[key] = value; return true; },
    });
    return { makeCanvas: (w, h) => ({ width: w, height: h, getContext: () => ctx() }) };
});

import { wrapText, fitsWholeWords, fitSize } from '../../src/render/textWrap.js';
import { TextureRegistry } from '../../src/render/textures.js';
import { textStyle, palette } from '../../src/gui/core/theme.js';
import { ctx } from '../../src/gui/core/context.js';
import { Label } from '../../src/gui/render/label.js';
import { Button } from '../../src/gui/render/button.js';
import { Slot } from '../../src/gui/render/slot.js';
import { makeEnv } from './helpers.js';

const six = (s) => s.length * 6; // a plain measure: 6 units per character

describe('textWrap: whole words', () => {
    it('breakWords = false keeps a long word whole and cuts it with an ellipsis instead of breaking it', () => {
        expect(wrapText('Whirlwind Slash', 44, 2, six, true)).toEqual(['Whirlwi', 'nd…']); // the old behaviour: a word broken in the middle
        expect(wrapText('Whirlwind Slash', 44, 2, six, false)).toEqual(['Whirlw…', 'Slash']);
    });

    it('fitsWholeWords: every word whole, every line inside the box, no more lines than allowed', () => {
        expect(fitsWholeWords('Whirl Slash', 44, 2, six)).toBe(true);
        expect(fitsWholeWords('Whirlwind Slash', 44, 2, six)).toBe(false); // the word is wider than the box
        expect(fitsWholeWords('aa bb cc dd', 20, 2, six)).toBe(false); // would need four lines
        expect(fitsWholeWords('aa bb cc dd', 20, 0, six)).toBe(true); // any number of lines
    });

    it('fitSize picks the largest size that fits, the floor when none does, and the given size when it already fits', () => {
        const measureAt = (s) => (x) => x.length * s * 0.6;
        expect(fitSize('Whirl Slash', 44, 2, 10, 7, measureAt)).toBe(10);
        const size = fitSize('Whirlwind Slash', 44, 2, 10, 7, measureAt);
        expect(size).toBeLessThan(10);
        expect(size).toBeGreaterThanOrEqual(7);
        expect(fitsWholeWords('Whirlwind Slash', 44, 2, measureAt(size))).toBe(true);
        expect(fitsWholeWords('Whirlwind Slash', 44, 2, measureAt(size + 0.5))).toBe(false); // the largest one
        expect(fitSize('Supercalifragilistic', 30, 1, 10, 8, measureAt)).toBe(8); // nothing fits: the floor
    });
});

describe('the text cache: fitMin', () => {
    let reg;
    const style = textStyle({ size: 10, color: 0xffffff });
    beforeEach(() => { reg = new TextureRegistry(); });

    it('shrinks a text whose word is too wide, wrapping at the space only', () => {
        const rec = reg.acquireText('Whirlwind Slash', style, 1, 1, 50, 2, 7);
        expect(rec.size).toBe(9);
        expect(rec.lines).toBe(2);
        expect(rec.tw).toBeLessThanOrEqual(50);
    });

    it('leaves a text that fits at the style size, and without fitMin nothing changes', () => {
        expect(reg.acquireText('Slash', style, 1, 1, 50, 2, 7).size).toBe(10);
        const plain = reg.acquireText('Whirlwind Slash', style, 1, 1, 50, 2);
        expect(plain.size).toBe(10);
        expect(reg.acquireText('Whirlwind Slash', style, 1, 1, 50, 2, 7)).not.toBe(plain); // another record: fitMin is in the key
    });

    it('a word too wide even at the floor ends in an ellipsis inside the box', () => {
        const rec = reg.acquireText('Supercalifragilistic', style, 1, 1, 30, 1, 8);
        expect(rec.size).toBe(8);
        expect(rec.lines).toBe(1);
        expect(rec.tw).toBeLessThanOrEqual(30);
    });
});

describe('Label, Button and Slot over the real text cache', () => {
    let env;
    beforeEach(() => {
        env = makeEnv();
        ctx.registry = new TextureRegistry();
    });
    afterEach(() => env.dispose());

    it('a Label with fitMin reports the font size it was drawn at', () => {
        const style = textStyle({ size: 12, color: palette.text });
        const fits = new Label({ text: 'Mouse', style, maxW: 80, maxLines: 1, fitMin: 8 });
        expect(fits.fontSize).toBe(12);
        const tight = new Label({ text: '[Möŕé~~]', style, maxW: 30, maxLines: 1, fitMin: 8 });
        expect(tight.fontSize).toBeLessThan(12);
        expect(tight.w).toBeLessThanOrEqual(30);
        tight.setFit(0); // off again: the old behaviour, the style's size
        expect(tight.fontSize).toBe(12);
    });

    it('a button of a given width keeps its label inside, shrinking it (a long word of a future language)', () => {
        const normal = new Button({ text: 'Journal', w: 138 });
        expect(normal.label.fontSize).toBe(14);
        const long = new Button({ text: '[Ŝŵîţçĥ Çĥàŕàçţéŕ~~~~~~~~~~~~~~~~]', w: 138 });
        expect(long.label.fontSize).toBeLessThan(14);
        expect(long.label.w).toBeLessThanOrEqual(138 - 12);
        const autoSized = new Button({ text: '[Ŝŵîţçĥ Çĥàŕàçţéŕ~~~~~~~~~~~~~~~~]' });
        expect(autoSized.label.fontSize).toBe(14); // a button that follows its label has nothing to fit
        expect(autoSized.w).toBeGreaterThan(138);
    });

    it('a round (square) button keeps its label inside the box', () => {
        const more = new Button({ text: '[Möŕé~~]', textStyle: textStyle({ size: 12, color: palette.textHud, bold: true }) });
        more.setSquare(true);
        more.onMeasure(); // the layout pass does this
        expect(more.w).toBe(40);
        expect(more.label.w).toBeLessThanOrEqual(40);
        expect(more.label.fontSize).toBeLessThan(12);
        more.setText('More');
        more.onMeasure();
        expect(more.label.fontSize).toBe(12); // the English word is not touched
    });

    it('a hotbar slot gives the key, the name and the level line each its own band, and the words stay whole', () => {
        const slot = new Slot({ key: '4', name: 'Whirlwind Slash', cost: '[Lv. 4~~~]' });
        const { nameLabel, costLabel, keyLabel } = slot;
        expect(nameLabel.fontSize).toBeLessThanOrEqual(10);
        expect(nameLabel.x).toBeGreaterThanOrEqual(2); // off the left border
        expect(nameLabel.x + nameLabel.w).toBeLessThanOrEqual(slot.w - 2);
        expect(nameLabel.y).toBeGreaterThanOrEqual(keyLabel.y + keyLabel.h - 2); // below the key row
        expect(nameLabel.y + nameLabel.h).toBeLessThanOrEqual(costLabel.y + 1); // above the cost line
        expect(costLabel.x + costLabel.w).toBeLessThanOrEqual(slot.w - 3); // off the right border
        expect(costLabel.y + costLabel.h).toBeLessThanOrEqual(slot.h - 1); // off the bottom border
        expect(costLabel.x).toBeGreaterThanOrEqual(2);
    });

    it('a hotbar slot keeps the English look: a short name and a short level line are drawn at the normal size', () => {
        const slot = new Slot({ key: '2', name: 'Charge', cost: 'Lv. 4' });
        expect(slot.nameLabel.fontSize).toBe(10);
        expect(slot.costLabel.fontSize).toBe(10);
    });
});
