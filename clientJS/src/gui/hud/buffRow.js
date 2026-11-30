// Buff chips: a wrapping row of small panels (name over a depleting bar) for ONE BuffModel - the player's own bar, or the selected target's
// compact row. Port of ui/hud/buffRow.js.
//   const row = createBuffRow({ model, catalog, clock, compact, maxW });   mount row.widget;   row.setSource(model | null);   row.dispose()
// Re-filled when the model changes (the list is short; the chips are POOLED, nothing is created per change after the first few). The
// depleting bar of a chip with a real expiry is advanced ~15x a second by the row's own update (no per-frame allocation); a many-hours zone
// buff keeps an empty bar (as the DOM did). Status-tagged control effects (Rooted / Feared / Charging / Slowed) get the icy-blue chip.
// Tapping (touch) or hovering (mouse) a chip shows its tooltip (logic/buffTooltipText.js).

import { Flow } from '../core/widget.js';
import { Label } from '../render/label.js';
import { Panel } from '../render/panel.js';
import { Rect } from '../render/rect.js';
import { palette, textStyle, metrics } from '../core/theme.js';
import { ctx } from '../core/context.js';
import { statusEffectLabel, computeBuffRemaining } from '../../logic/skillUiMath.js';
import { buildBuffTooltipContent, NO_REAL_EXPIRY_THRESHOLD_MS } from '../../logic/buffTooltipText.js';
import { t } from '../../i18n/index.js';
import { createBinds } from './binds.js';

const PAD_X = 6;
const PAD_TOP = 2;
const PAD_BOTTOM = 3;
const BAR_H = 3;
const STEP_MS = 66;
const NAME_STYLE = textStyle({ size: metrics.fsSm, color: palette.textHud });
const CONTROL_STYLE = textStyle({ size: metrics.fsSm, color: palette.controlFxText });
/** The control-effect chip: blue border and a soft blue halo (theme.css .chip.control). */
const CONTROL_PANEL = { fill: palette.panelHud, fillAlpha: 0.85, border: palette.mp, borderWidth: 1, radius: 4, shadow: { blur: 4, dy: 0, alpha: 0.6, color: palette.mp } };

class BuffChip extends Panel {
    constructor(compact) {
        super({ style: 'hud', blocks: true, name: 'BuffChip' });
        this.compact = compact;
        this.nameLabel = new Label({ text: '', style: NAME_STYLE, maxW: 200, maxLines: 1 });
        this.track = new Rect({ color: palette.black, alpha: 0.5, h: BAR_H });
        this.fill = new Rect({ color: palette.gold, h: BAR_H });
        this.add(this.nameLabel, this.track, this.fill);
        this.control = false;
        this.buff = null; // { buffId, stacks, appliedAt, expiresAt, statusEffect, power } of the entry shown
        this.live = false; // the bar depletes (a real expiry)
        this.ratio = 0;
        this.entry = null;
        this.statusLabel = null;
        this.tooltip = null;
    }

    setControl(on) {
        if (on === this.control) return;
        this.control = on;
        this.setStyle(on ? CONTROL_PANEL : 'hud');
        this.nameLabel.setStyle({ color: (on ? CONTROL_STYLE : NAME_STYLE).color });
        this.fill.setColor(on ? palette.mp : palette.gold);
    }

    setRatio(r) {
        this.ratio = r;
        this.fill.place(PAD_X, PAD_TOP + this.nameLabel.h + 2, Math.max(0, (this.w - PAD_X * 2) * r), BAR_H);
        this._markDirty();
    }

    minWidth() {
        return (this.compact ? 4.5 : 6.5) * metrics.fsSm;
    }

    onMeasure() {
        const w = Math.max(this.minWidth(), this.nameLabel.w + PAD_X * 2);
        const h = PAD_TOP + this.nameLabel.h + 2 + BAR_H + PAD_BOTTOM;
        if (w !== this.w || h !== this.h) {
            this.w = w;
            this.h = h;
            this.onResize();
        }
    }

    onArrange() {
        const iw = this.w - PAD_X * 2;
        this.nameLabel.place(PAD_X, PAD_TOP, this.nameLabel.w, this.nameLabel.h);
        const y = PAD_TOP + this.nameLabel.h + 2;
        this.track.place(PAD_X, y, iw, BAR_H);
        this.fill.place(PAD_X, y, Math.max(0, iw * this.ratio), BAR_H);
    }
}

class BuffFlow extends Flow {
    constructor(o, tick) {
        super(o);
        this._tick = tick;
        this._acc = STEP_MS;
    }

    onUpdate(dtMs) {
        this._acc += dtMs;
        if (this._acc < STEP_MS) return true;
        this._acc = 0;
        return this._tick();
    }
}

export function createBuffRow({ model = null, catalog, clock, compact = false, maxW = 260 }) {
    const binds = createBinds();
    const chips = [];
    const row = new BuffFlow({ dir: 'row', gap: 4, wrap: true, maxW, name: compact ? 'BuffRowCompact' : 'BuffRow' }, tick);
    row.visible = false;
    let source = null;
    let off = null;

    /** One depletion step: advances the bar of every live chip. Returns whether any chip is still live (the row then stays on the update list). */
    function tick() {
        const now = clock.now();
        let any = false;
        for (let i = 0; i < chips.length; i++) {
            const c = chips[i];
            if (!c.visible || !c.live) continue;
            const b = c.buff;
            const total = b.expiresAt - b.appliedAt;
            const left = b.expiresAt - now;
            if (total <= 0 || left <= 0) { c.live = false; c.setRatio(0); continue; }
            c.setRatio(left / total);
            any = true;
        }
        return any;
    }

    function chipAt(i) {
        let c = chips[i];
        if (!c) {
            c = new BuffChip(compact);
            c.tooltip = () => (c.buff ? buildBuffTooltipContent(c.buff.buffId, c.buff.stacks, c.buff.appliedAt, c.buff.expiresAt, clock.now(), c.entry, c.statusLabel, c.buff.power) : null);
            chips.push(c);
            row.add(c);
        }
        return c;
    }

    function render() {
        const list = source ? source.list() : [];
        const now = clock.now();
        let anyLive = false;
        for (let i = 0; i < list.length; i++) {
            const buff = list[i];
            const c = chipAt(i);
            const label = statusEffectLabel(buff.statusEffect);
            const entry = catalog ? catalog.getEntry(buff.buffId) : null;
            const display = label || (entry && entry.name) || buff.buffId;
            c.buff = buff;
            c.entry = entry;
            c.statusLabel = label;
            c.setControl(label !== null);
            c.nameLabel.setText(buff.stacks > 1 ? t('buff.chip_stacks', { name: display, count: buff.stacks }) : display);
            const rem = computeBuffRemaining(buff.appliedAt, buff.expiresAt, now);
            // A zone buff with a many-hours "duration" is not a countdown: its bar stays empty (the DOM drew scaleX(0)).
            c.live = rem !== null && rem.remainingMs < NO_REAL_EXPIRY_THRESHOLD_MS;
            c.setRatio(rem === null || rem.remainingMs >= NO_REAL_EXPIRY_THRESHOLD_MS ? 0 : rem.ratio);
            c.visible = true;
            anyLive = anyLive || c.live;
        }
        for (let i = list.length; i < chips.length; i++) {
            chips[i].visible = false;
            chips[i].buff = null;
            chips[i].live = false;
        }
        row.visible = list.length > 0;
        if (anyLive) row.requestUpdate();
    }

    function setSource(next) {
        if (off) off();
        source = next;
        off = source ? source.on('changed', render) : null;
        render();
    }

    setSource(model);
    return {
        widget: row, chips, render, setSource, tick,
        dispose() {
            if (off) off();
            off = null;
            binds.dispose();
            row.destroy();
        },
    };
}
