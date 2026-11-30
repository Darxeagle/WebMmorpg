// Bar: a stat bar (HP / MP / EXP / quest progress) - dark back, a fill whose WIDTH changes (a scaled sprite: no texture work) and a centred value text.
//
//   new Bar({ w, h, kind: 'hp'|'mp'|'exp'|'plain', color, colorByRatio, text: true, back: true })
//   bar.setValue(cur, max)    fill = cur / max, text "cur/max" (rounded); re-rasterises the text only when the numbers changed
//   bar.setUnknown()          empty bar and a dash (mana before the first ManaUpdate)
//   bar.setMax()              a full bar and "MAX" (the exp bar at the level cap: there is no next level)
//   bar.setText(str)          custom text instead of cur/max;   bar.setKind(kind)   bar.setColor(rgb)
// kind sets the fill colour from the theme (hp green, mp blue, exp purple); `colorByRatio` (hp) follows logic/hpTier.js (green > 50 %, yellow > 20 %,
// red below), the same rule as the world plates and the DOM bars.

import { Widget } from '../core/widget.js';
import { Rect } from './rect.js';
import { Label } from './label.js';
import { palette, texts, textStyle } from '../core/theme.js';
import { hpColor } from '../../logic/hpTier.js';
import { t } from '../../i18n/index.js';

/** The value text is centred in the bar (a Label takes its alignment from its style, so `align` has to be in it). */
const VALUE_STYLE = textStyle({ ...texts.bar, align: 'center' });
const KIND_COLOR = { hp: palette.hp, mp: palette.mp, exp: palette.exp, plain: palette.gold };

export class Bar extends Widget {
    constructor(o = {}) {
        super({ w: 120, h: 14, ...o });
        this.kind = o.kind || 'plain';
        this.colorByRatio = Boolean(o.colorByRatio ?? this.kind === 'hp');
        this._color = o.color ?? KIND_COLOR[this.kind] ?? palette.gold;
        this.ratio = 0;
        this._key = '';
        this.back = new Rect({ w: this.w, h: this.h, color: 0x000000, alpha: o.back === false ? 0 : 0.5 });
        this.fill = new Rect({ w: 0, h: this.h, color: this._color });
        this.add(this.back, this.fill);
        this.label = o.text === false ? null : new Label({ w: this.w, h: this.h, align: 'center', valign: 'middle', style: o.textStyle || VALUE_STYLE, text: '' });
        if (this.label) this.add(this.label);
        if (o.value !== undefined) this.setValue(o.value, o.max ?? 1);
    }

    setValue(cur, max) {
        const key = `${cur}/${max}`;
        if (key === this._key) return this;
        this._key = key;
        const ratio = max > 0 ? Math.min(1, Math.max(0, cur / max)) : 0;
        this._setRatio(ratio);
        if (this.label) this.label.setText(`${Math.round(Number(cur) || 0)}/${Math.round(Number(max) || 0)}`);
        return this;
    }

    setUnknown() {
        if (this._key === 'unknown') return this;
        this._key = 'unknown';
        this._setRatio(0);
        if (this.label) this.label.setText('-');
        return this;
    }

    setMax() {
        if (this._key === 'max') return this;
        this._key = 'max';
        this._setRatio(1);
        if (this.label) this.label.setText(t('hud.bar_max'));
        return this;
    }

    setText(t) {
        if (this.label) this.label.setText(t);
        return this;
    }

    setKind(kind) {
        this.kind = kind;
        this.setColor(KIND_COLOR[kind] ?? palette.gold);
        return this;
    }

    setColor(rgb) {
        this._color = rgb;
        this._paint();
        return this;
    }

    _setRatio(ratio) {
        this.ratio = ratio;
        this._paint();
    }

    _paint() {
        const c = this.colorByRatio ? hpColor(this.ratio) : this._color;
        this.fill.setColor(c);
        this.fill.place(0, 0, this.w * this.ratio, this.h); // placed directly: a value change never asks for a layout pass
        this._markDirty();
    }

    onResize() {
        this.back.place(0, 0, this.w, this.h);
        if (this.label) {
            this.label.setMaxWidth(Math.max(1, this.w), 1); // the text may use the whole bar (the Label default 60 cut "100/100" where the gui scale is small)
            this.label.place(0, 0, this.w, this.h);
        }
        this._paint();
    }
}
