// Slot: one hotbar cell - key label (top-left), skill name (2 lines max, centre), cost (bottom-right), a cooldown shade with seconds, an "auto" mark
// and an armed outline. Port of the DOM `.slot` (ui/hud/hotbar.js + theme.css).
//
//   new Slot({ key: '1', name: 'Fireball', cost: '20 MP', size, onPress, armed, auto })
//   slot.setKey / setName / setCost (strings; '' hides)        slot.setArmed(bool)   slot.setAuto(bool)
//   slot.setCooldown(remainingMs, totalMs)    shade covers the bottom `remaining / total` of the slot and the seconds count down, driven by the gui's
//                                             per-frame update (no per-frame work while idle). Call again to resync; (0, x) clears it.
//   slot.clearCooldown()   slot.cooldownRemaining
//   slot.setLocked(level)  a skill not learned yet: dimmed (the cost line then carries "Ур. N", set by the bar); 0 unlocks   slot.lockedLevel
//   slot.setOnPress(fn)    fn(e) at pointer DOWN (like the DOM hotbar: a skill fires on press, not on release); e.ctrl / e.shift = "force"
//   slot.tooltip = () => ({ name, meta, lines })               hover (mouse) / tap (touch) tooltip, shown by the gui's tooltip layer
// Size: `size` (UI px) or, by default, the DOM rule slotSize() = max(48, 44 CSS px); it follows the scale on rescale.

import { Widget } from '../core/widget.js';
import { Panel } from './panel.js';
import { Label } from './label.js';
import { Rect } from './rect.js';
import { palette, alpha, textStyle, texts, slotSize } from '../core/theme.js';
import { ctx } from '../core/context.js';
import { seconds } from '../../logic/fmt.js';

const CD_STEP_MS = 100;
const LOCKED_ALPHA = 0.55;
const COST_STYLE = textStyle({ size: 10, color: palette.mp });
const KEY_STYLE = textStyle({ size: 10, color: palette.textDim });
const NAME_STYLE = textStyle({ size: 10, color: palette.textHud, align: 'center', lineHeight: 1.05 });
const CD_STYLE = textStyle({ size: 13, color: palette.white, bold: true, stroke: palette.black, align: 'center' });
const AUTO_STYLE = textStyle({ size: 10, color: 0x1e1a10 });

export class Slot extends Widget {
    constructor(o = {}) {
        const fixed = o.size > 0;
        const size = fixed ? o.size : slotSize();
        super({ ...o, w: size, h: size, interactive: true });
        this._fixedSize = fixed;
        this._armed = Boolean(o.armed);
        this._rem = 0;
        this._total = 0;
        this._step = -1;
        this._press = o.onPress || null;
        /** The level a locked slot opens at; 0 when it is not locked. */
        this.lockedLevel = 0;
        this.panel = new Panel({ style: this._armed ? 'slotArmed' : 'slot', w: size, h: size });
        this.keyLabel = new Label({ text: o.key || '', style: KEY_STYLE });
        this.nameLabel = new Label({ text: o.name || '', style: NAME_STYLE, w: size - 2, h: Math.round(size * 0.6), valign: 'middle', maxLines: 2 });
        this.costLabel = new Label({ text: o.cost || '', style: COST_STYLE });
        this.shade = new Rect({ w: size, h: 0, color: palette.cooldown, alpha: alpha.cooldown, visible: false });
        this.cdLabel = new Label({ text: '', style: CD_STYLE, w: size, h: size, valign: 'middle' });
        this.autoBadge = new Widget({ visible: Boolean(o.auto) });
        this.autoBg = new Rect({ color: palette.gold });
        this.autoLabel = new Label({ text: 'auto', style: AUTO_STYLE });
        this.autoBadge.add(this.autoBg, this.autoLabel);
        this.add(this.panel, this.keyLabel, this.nameLabel, this.costLabel, this.shade, this.cdLabel, this.autoBadge);
        this._layout();
    }

    get cooldownRemaining() { return this._rem; }

    setKey(t) { this.keyLabel.setText(t || ''); this._layout(); return this; }
    setName(t) { this.nameLabel.setText(t || ''); return this; }
    setCost(t) { this.costLabel.setText(t || ''); this._layout(); return this; }
    setOnPress(fn) { this._press = fn || null; return this; }

    /** Locks the slot until character level `level` (a skill not learned yet): dimmed. 0 unlocks it. A locked slot still takes presses. */
    setLocked(level) {
        this.lockedLevel = Math.max(Math.trunc(Number(level)) || 0, 0);
        this.alpha = this.lockedLevel > 0 ? LOCKED_ALPHA : 1;
        return this;
    }

    setArmed(on) {
        on = Boolean(on);
        if (on === this._armed) return this;
        this._armed = on;
        this.panel.setStyle(on ? 'slotArmed' : 'slot');
        return this;
    }

    setAuto(on) {
        this.autoBadge.visible = Boolean(on);
        return this;
    }

    setCooldown(remainingMs, totalMs) {
        if (!(remainingMs > 0) || !(totalMs > 0)) return this.clearCooldown();
        this._rem = remainingMs;
        this._total = Math.max(totalMs, remainingMs);
        this._step = -1;
        this._paintCooldown();
        this.requestUpdate();
        return this;
    }

    clearCooldown() {
        if (this._rem === 0 && !this.shade.visible) return this;
        this._rem = 0;
        this._total = 0;
        this._step = -1;
        this.shade.visible = false;
        this.cdLabel.setText('');
        this._markDirty();
        return this;
    }

    _paintCooldown() {
        const ratio = this._rem / this._total;
        const h = this.h * ratio;
        this.shade.place(0, this.h - h, this.w, h);
        this.shade.visible = true;
        const step = Math.floor(this._rem / CD_STEP_MS);
        if (step !== this._step) {
            this._step = step;
            this.cdLabel.setText(seconds(this._rem));
        }
        this._markDirty();
    }

    onUpdate(dtMs) {
        if (this._rem <= 0) return false;
        this._rem -= dtMs;
        if (this._rem <= 0) { this.clearCooldown(); return false; }
        this._paintCooldown();
        return true;
    }

    _layout() {
        const w = this.w;
        const h = this.h;
        this.keyLabel.place(3, 1, this.keyLabel.w, this.keyLabel.h);
        this.nameLabel.place(1, Math.round(h * 0.2), w - 2, Math.round(h * 0.6));
        this.costLabel.place(w - 3 - this.costLabel.w, h - 1 - this.costLabel.h, this.costLabel.w, this.costLabel.h);
        this.cdLabel.place(0, 0, w, h);
        const bw = this.autoLabel.w + 6;
        this.autoBadge.place(w - 2 - bw, 1, bw, this.autoLabel.h);
        this.autoBg.place(0, 0, bw, this.autoLabel.h);
        this.autoLabel.place(3, 0, this.autoLabel.w, this.autoLabel.h);
        if (this._rem > 0) this._paintCooldown();
    }

    onResize() {
        this.panel.place(0, 0, this.w, this.h);
        this._layout();
    }

    onRescale() {
        if (!this._fixedSize) {
            const s = slotSize();
            if (s !== this.w) this.setSize(s, s);
        }
        this._layout();
    }

    onPointerDown(e) {
        if (e.type === 'mouse' && e.button !== 0) return true;
        if (this._press) this._press(e);
        return true;
    }
}

export { texts };
