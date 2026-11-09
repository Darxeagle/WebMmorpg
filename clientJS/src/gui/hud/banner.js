// The red "Connection lost. Reconnecting..." strip across the top of the screen (port of ui/connBanner.js), drawn in the gui's overlay layer so it
// sits above windows and toasts. It never takes a pointer. The text starts below the safe-area inset (Telegram's header / a notch).
//
//   const banner = createBanner({ layer });       banner.show(text?)   banner.hide()   banner.isShown()   banner.widget   banner.dispose()
//   bindReconnector(banner, session, binds)       the app's wiring: reconnector 'start' shows it; 'cancelled' / 'recovered' / 'gaveUp' and a selected
//                                                 character hide it (app.js _onCharacterSelected / _onRecovered / _onGaveUp do the same on the DOM banner)

import { Widget } from '../core/widget.js';
import { Rect } from '../render/rect.js';
import { Label } from '../render/label.js';
import { textStyle, palette, metrics } from '../core/theme.js';
import { ctx } from '../core/context.js';

export const DEFAULT_TEXT = 'Connection lost. Reconnecting...';
const PAD_Y = 6;
const TEXT_STYLE = textStyle({ size: metrics.fsLg, color: palette.toastText, align: 'center' });

class BannerWidget extends Widget {
    constructor() {
        super({ name: 'ConnBanner', visible: false });
        this.back = new Rect({ color: palette.banner });
        this.label = new Label({ text: DEFAULT_TEXT, style: TEXT_STYLE, maxW: 600 });
        this.add(this.back, this.label);
        this.setAnchor({ h: 'stretch', v: 'top' });
    }

    onMeasure() {
        const g = ctx.gui;
        const top = g ? g.size.safe.t : 0;
        const h = top + PAD_Y * 2 + this.label.h;
        if (h !== this.h) {
            this.h = h;
            this.onResize();
        }
    }

    onArrange() {
        const g = ctx.gui;
        const top = g ? g.size.safe.t : 0;
        this.back.place(0, 0, this.w, this.h);
        this.label.place(Math.round((this.w - this.label.w) / 2), top + PAD_Y, this.label.w, this.label.h);
        this.arrangeAnchored();
    }
}

export function createBanner({ layer, defaultText = DEFAULT_TEXT } = {}) {
    const widget = new BannerWidget();
    if (layer) layer.add(widget);
    return {
        widget,
        show(text = defaultText) {
            widget.label.setText(text);
            widget.visible = true;
        },
        hide() {
            widget.visible = false;
        },
        isShown: () => widget.visible,
        dispose() {
            widget.destroy();
        },
    };
}

/** Wires a banner to a Session: the Reconnector's lifecycle events and the character-selected / rejected / replaced session events. */
export function bindReconnector(banner, session, binds) {
    if (!session) return;
    const rc = session.reconnector;
    if (rc) {
        binds.on(rc, 'start', () => banner.show());
        for (const ev of ['cancelled', 'recovered', 'gaveUp']) binds.on(rc, ev, () => banner.hide());
    }
    for (const ev of ['characterSelected', 'sessionRejected', 'sessionReplaced']) binds.on(session, ev, () => banner.hide());
}
