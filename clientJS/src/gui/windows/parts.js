// Building blocks the gui windows share (port of ui/windows/parts.js: noteLabel / caption / rule / listRow) plus the text styles of the DOM
// windows.css. Everything here is made for ONE build of a window: windows build their widgets when they open and drop them when they close.
//
//   TEXT                    ready text styles (body, strong, dim, muted, hint, caption, gold, goldHot, name, ...)
//   column(w, gap) / row(gap)   a fixed-width column Flow (height follows the content) / a row Flow, children aligned at the start
//   text(str, w, style)     a wrapping Label at most `w` UI px wide
//   caption(str) / note(str) / hint(str, w) / rule(w) / spacer(h)      caption = a section header, always in capitals
//   actionButton(text, o)   a Button no narrower than `minW` (a fixed width needs the label measured first)
//   new ListRow({ w, text, actionText, onAction, disabled, indicator, item, details })   one row of a list: optional quest glyph, optional item icon
//       (`item` = an entry with icon / name / equipSlot, drawn by render/itemIcon.js), wrapping text, one action button; `details` = [{ text, lacking }] are extra small lines under the text (a recipe's ingredients; `lacking` paints one in the error colour)
//       row.setDisabled(bool)   row.action (the Button)   row.label   row.detailLabels
//   new ToggleStrip({ w, labels, selected, onChoose })   a row of equal buttons that act as one radio choice (the journal's sections): `onChoose(index)`
//       fires on every press (also on the lit one); strip.select(index) lights one without firing; strip.selected

import { Widget, Flow } from '../core/widget.js';
import { Label } from '../render/label.js';
import { Rect } from '../render/rect.js';
import { Panel } from '../render/panel.js';
import { Button } from '../render/button.js';
import { ItemIcon } from '../render/itemIcon.js';
import { palette, textStyle, metrics } from '../core/theme.js';
import { lookupGlyph } from '../../logic/questIndicatorGlyphs.js';
import { capitals } from '../../i18n/index.js';

export const TEXT = Object.freeze({
    body: textStyle({ size: metrics.fs, color: palette.text }),
    strong: textStyle({ size: metrics.fs, color: palette.textStrong }),
    strongBold: textStyle({ size: metrics.fs, color: palette.textStrong, bold: true }),
    hud: textStyle({ size: metrics.fs, color: palette.textHud }),
    dim: textStyle({ size: metrics.fs, color: palette.textDim }),
    muted: textStyle({ size: metrics.fs, color: palette.textMuted }),
    hint: textStyle({ size: metrics.fsSm, color: palette.textMuted }),
    small: textStyle({ size: metrics.fsSm, color: palette.textHud }),
    smallDim: textStyle({ size: metrics.fsSm, color: palette.textDim }),
    caption: textStyle({ size: metrics.fsSm, color: palette.textMuted, bold: true }),
    gold: textStyle({ size: metrics.fs, color: palette.gold, bold: true }),
    goldSmall: textStyle({ size: metrics.fsSm, color: palette.gold }),
    goldHot: textStyle({ size: metrics.fsSm, color: palette.goldHot, bold: true }),
    name: textStyle({ size: Math.round(metrics.fs * 1.35), color: palette.gold, bold: true }),
    level: textStyle({ size: Math.round(metrics.fs * 1.6), color: palette.goldHot, bold: true }),
    glyphGold: textStyle({ size: Math.round(metrics.fs * 1.3), color: palette.goldHot, bold: true }),
    glyphGray: textStyle({ size: Math.round(metrics.fs * 1.3), color: 0x999999, bold: true }),
    check: textStyle({ size: Math.round(metrics.fs * 1.2), color: palette.goldHot, bold: true }),
    error: textStyle({ size: metrics.fsSm, color: palette.error }),
});

/** A column with a fixed width whose height follows the content. */
export function column(w, gap = 8) {
    return new Flow({ dir: 'column', gap, w });
}

/** A row that is as wide as its content. */
export function row(gap = 8, align = 'center') {
    return new Flow({ dir: 'row', gap, align });
}

/** A Label that wraps at `w` UI px. */
export function text(str, w, style = TEXT.body) {
    return new Label({ text: str, style, maxW: w });
}

/** A section header. One rule for every header: capitals, made here (so a table cell's own case does not matter and no language differs). */
export function caption(str) {
    return new Label({ text: capitals(str), style: TEXT.caption });
}

/** A dim one-line note ("Empty", "Nothing to sell"). */
export function note(str, w = 0) {
    return new Label({ text: str, style: TEXT.muted, maxW: w });
}

export function hint(str, w) {
    return new Label({ text: str, style: TEXT.hint, maxW: w });
}

/** A thin rule between sections. */
export function rule(w) {
    return new Rect({ w, h: 1, color: palette.borderDim });
}

export function spacer(h) {
    return new Widget({ w: 1, h });
}

/**
 * A Button whose width is at least `minW` (and `w` when given). The auto size of a Button follows its label, so a minimum width means measuring
 * once and making it again at the wider size when it came out narrower.
 */
export function actionButton(label, { minW = 0, w = 0, h = 0, kind = 'normal', enabled = true, lit = false, onTap = null } = {}) {
    const make = (width) => new Button({ text: label, kind, enabled, lit, onTap, w: width, h });
    let b = make(w);
    if (!w && minW > 0 && b.w < minW) {
        b.destroy();
        b = make(minW);
    }
    return b;
}

const PAD_L = 10;
const PAD_R = 6;
const GAP = 8;
const DETAIL_GAP = 2;
const ROW_ICON = 36;

/**
 * One row of a window list (merchant, gossip): a quest glyph ('!' / '?' in the gold or gray tier) when the server's QuestIndicator names
 * one, the text (wraps to the space left of the button), and ONE action button. `disabled` greys the button out and swallows its taps.
 */
export class ListRow extends Widget {
    constructor({ w, text: label, actionText, onAction, disabled = false, indicator = null, item = null, actionMinW = 92, details = [] }) {
        super({ w });
        this._enabled = !disabled;
        this._onAction = onAction || null;
        this.bg = new Panel({ style: 'cell', w, h: 1 });
        const glyph = lookupGlyph(indicator);
        this.glyph = glyph ? new Label({ text: glyph.glyph, style: glyph.tier === 'gold' ? TEXT.glyphGold : TEXT.glyphGray }) : null;
        this.action = actionButton(actionText, { minW: actionMinW, enabled: !disabled, onTap: () => { if (this._enabled && this._onAction) this._onAction(); } });
        this.icon = item ? new ItemIcon({ item, size: ROW_ICON }) : null;
        const left = PAD_L + (this.glyph ? this.glyph.w + GAP : 0) + (this.icon ? ROW_ICON + GAP : 0);
        const textW = Math.max(40, w - left - GAP - this.action.w - PAD_R);
        this.label = new Label({ text: label, style: TEXT.body, maxW: textW });
        this.add(this.bg);
        if (this.glyph) this.add(this.glyph);
        if (this.icon) this.add(this.icon);
        this.add(this.label, this.action);
        this.detailLabels = details.map((d) => new Label({ text: d.text, style: d.lacking ? TEXT.error : TEXT.smallDim, maxW: textW }));
        this.add(...this.detailLabels);
        const textH = this.label.h + this.detailLabels.reduce((sum, d) => sum + d.h + DETAIL_GAP, 0);
        this.h = Math.max(this.action.h + 8, textH + 12, this.icon ? ROW_ICON + 12 : 0);
        this.bg.place(0, 0, w, this.h);
        if (this.glyph) this.glyph.place(PAD_L, Math.round((this.h - this.glyph.h) / 2), this.glyph.w, this.glyph.h);
        if (this.icon) this.icon.place(PAD_L + (this.glyph ? this.glyph.w + GAP : 0), Math.round((this.h - ROW_ICON) / 2), ROW_ICON, ROW_ICON);
        let y = Math.round((this.h - textH) / 2);
        this.label.place(left, y, this.label.w, this.label.h);
        y += this.label.h;
        for (const d of this.detailLabels) {
            y += DETAIL_GAP;
            d.place(left, y, d.w, d.h);
            y += d.h;
        }
        this.action.place(w - PAD_R - this.action.w, Math.round((this.h - this.action.h) / 2), this.action.w, this.action.h);
    }

    setDisabled(on) {
        this._enabled = !on;
        this.action.setEnabled(!on);
        return this;
    }
}

/**
 * A row of equal-width buttons that act as one radio choice (port of components/toggle_strip.gd): the lit one is the current choice, pressing
 * the lit one again keeps it lit (a choice cannot be switched off).
 */
export class ToggleStrip extends Flow {
    constructor({ w, labels, selected = 0, onChoose = null, gap = 8 }) {
        super({ dir: 'row', gap });
        this.selected = selected;
        this._onChoose = onChoose;
        const btnW = Math.floor((w - gap * (labels.length - 1)) / labels.length);
        this.buttons = labels.map((text, i) => actionButton(text, { w: btnW, lit: i === selected, onTap: () => { this.select(i); if (this._onChoose) this._onChoose(i); } }));
        this.add(...this.buttons);
    }

    /** Lights the button at `index` and darkens the rest, without calling onChoose. */
    select(index) {
        this.selected = index;
        this.buttons.forEach((b, i) => b.setLit(i === index));
        return this;
    }
}
