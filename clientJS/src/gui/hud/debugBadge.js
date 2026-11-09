// The red "!N" debug badge drawn in the gui (D21): the DOM badge of perf/debugPanel.js would sit above the animated canvas and hide it in Telegram's
// Android WebView, so while the world runs this widget stands in for it. Same triggers as the DOM one: it appears once any error was collected
// (perf/errorLog.js; the no-frame / no-tile watchdogs, failed frames and a blank canvas all record one) and a tap opens the DOM debug panel
// (errorLog.requestOpen -> boot.js loads it; opening it pauses the world, see world/gameWorld.js). The 5 taps on the player's name in the status
// panel use the same request.
//
//   const badge = createDebugBadge({ layer });      badge.sync()      badge.dispose()
// While it exists errorLog.setGuiBadge(true) keeps the DOM badge hidden; dispose() gives the job back.

import { Widget } from '../core/widget.js';
import { Panel } from '../render/panel.js';
import { Label } from '../render/label.js';
import { textStyle } from '../core/theme.js';
import { getErrorCount, onError, requestOpen, setGuiBadge } from '../../perf/errorLog.js';

const STYLE = { fill: 0xc62828, fillAlpha: 1, border: 0xffffff, borderWidth: 2, radius: 14, shadow: null };
const TEXT = textStyle({ size: 13, color: 0xffffff, bold: true });
const MIN_W = 30;
const PAD_X = 8;
const H = 28;

/** The badge text for an error count: '!3', '!99+'; '' when there is nothing to report. Pure. */
export function badgeText(count) {
    if (!(count > 0)) return '';
    return `!${count > 99 ? '99+' : count}`;
}

class BadgeWidget extends Widget {
    constructor(onOpen) {
        super({ name: 'DebugBadge', interactive: true, visible: false, hitPad: 6 });
        this.onOpen = onOpen;
        this.back = new Panel({ style: STYLE });
        this.label = new Label({ text: '!', style: TEXT });
        this.add(this.back, this.label);
        this.setAnchor('top-left', { to: 'safe', dx: 4, dy: 4 });
    }

    onMeasure() {
        const w = Math.max(MIN_W, this.label.w + PAD_X * 2);
        if (w !== this.w || H !== this.h) {
            this.w = w;
            this.h = H;
            this.onResize();
        }
    }

    onArrange() {
        this.back.place(0, 0, this.w, this.h);
        this.label.place(Math.round((this.w - this.label.w) / 2), Math.round((this.h - this.label.h) / 2), this.label.w, this.label.h);
        this.arrangeAnchored();
    }

    onTap() {
        this.onOpen();
    }
}

export function createDebugBadge({ layer, open = requestOpen } = {}) {
    const widget = new BadgeWidget(open);
    if (layer) layer.add(widget);
    const sync = () => {
        const text = badgeText(getErrorCount());
        if (text !== '') widget.label.setText(text);
        widget.visible = text !== '';
    };
    const off = onError(sync);
    setGuiBadge(true);
    sync();
    return {
        widget,
        sync,
        dispose() {
            off();
            setGuiBadge(false);
            widget.destroy();
        },
    };
}
