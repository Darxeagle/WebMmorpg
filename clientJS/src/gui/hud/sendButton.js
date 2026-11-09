// SendButton: the round "send" button at the right end of the portrait chat bar (the place and the look of Telegram's own send button): a paper plane
// dark on a filled gold circle (Telegram's is white on blue). Tapping it sends what the bar holds (the owner wires onTap to the field's submit); dim while the bar is empty.
//   new SendButton({ onTap })     button.setSize via place(x, y, w, h) (a square)

import { Graphics } from '../../render/pixiDeps.js';
import { Button } from '../render/button.js';

/** The plane in a 24 x 24 box: a lit wing and a darker fold (two triangles meeting at the tip). */
const WING = [2.5, 11.2, 21.5, 2.8, 10.2, 13.6];
const FOLD = [21.5, 2.8, 10.2, 13.6, 13.4, 21.2];
const FOLD_ALPHA = 0.7;
const INK = 0x1e1a10;

export class SendButton extends Button {
    constructor(o = {}) {
        super({ ...o, pill: true });
        this.icon = new Graphics();
        this.node.addChild(this.icon);
        this._drawIcon();
    }

    _drawIcon() {
        const g = this.icon;
        const k = Math.min(this.w, this.h) * 0.84 / 24; // the plane box is 84% of the button (the drawn plane is about 19 of its 24 units)
        const ox = (this.w - 24 * k) / 2 - k * 0.8; // optical centring: the mass of the plane sits left of its box
        const oy = (this.h - 24 * k) / 2;
        const pts = (a) => a.map((v, i) => (i % 2 === 0 ? ox + v * k : oy + v * k));
        g.clear();
        g.poly(pts(WING)).fill({ color: INK });
        g.poly(pts(FOLD)).fill({ color: INK, alpha: FOLD_ALPHA });
    }

    _refresh() {
        super._refresh();
        if (this.panel) this.panel.setStyle(this._pressed && this.enabled ? 'pillSendPressed' : 'pillSend');
    }

    onResize() {
        super.onResize();
        if (this.icon) this._drawIcon();
    }
}
