// The `?perf=1` measurement overlay drawn in the gui (D19 / D21): the DOM <pre> of perf/perf.js is hidden while the world runs (a DOM element above the
// animated canvas hides it in Telegram's Android WebView) and this panel shows the same lines (perf.lines()) instead, twice a second, under the fps counter.
//
//   const overlay = createPerfOverlay({ layer, perf });     overlay.setVisible(bool)    overlay.dispose()
// Does nothing (no widgets) when perf.enabled is false.

import { Label } from '../render/label.js';
import { textStyle } from '../core/theme.js';
import { ctx } from '../core/context.js';
import { FramePanel } from './framePanel.js';

export const UPDATE_MS = 500;
const MAX_LINES = 4;
const MAX_WIDTH = 560;
const MONO = 'ui-monospace, Menlo, Consolas, monospace';
const STYLE = textStyle({ size: 11, color: 0x66ff66, font: MONO });

class PerfPanel extends FramePanel {
    constructor(owner) {
        super({ style: 'hudDim', w: 200, padding: 4, gap: 1, blocks: false, name: 'PerfOverlay' });
        this.owner = owner;
        this._acc = 0;
        this.setAnchor('top', { to: 'safe', dy: 24 });
    }

    onUpdate(dtMs) {
        if (!this.owner.running) return false;
        this._acc += dtMs;
        if (this._acc >= UPDATE_MS) {
            this._acc = 0;
            this.owner.update();
        }
        return true;
    }
}

export function createPerfOverlay({ layer = null, perf }) {
    const enabled = Boolean(perf && perf.enabled);
    if (!enabled) return { widget: null, setVisible() {}, update() {}, dispose() {} };
    const owner = { running: false, update: () => update() };
    const panel = new PerfPanel(owner);
    const labels = [];
    for (let i = 0; i < MAX_LINES; i++) {
        const l = new Label({ text: '', style: STYLE, maxW: MAX_WIDTH - 8, maxLines: 0 });
        labels.push(l);
        panel.col.add(l);
    }
    panel.visible = false;
    if (layer) layer.add(panel);
    let shown = false;

    function fit() {
        const g = ctx.gui;
        const avail = g ? Math.max(120, g.size.uiW - 16) : MAX_WIDTH;
        const w = Math.min(MAX_WIDTH, avail);
        if (w !== panel.w) {
            panel.setWidth(w);
            for (const l of labels) l.setMaxWidth(w - 8, 0);
        }
    }

    function update() {
        const lines = perf.lines();
        fit();
        for (let i = 0; i < MAX_LINES; i++) {
            const text = i < lines.length ? lines[i] : '';
            labels[i].setText(text);
            labels[i].visible = text !== '';
        }
    }

    function sync() {
        panel.visible = shown;
        owner.running = shown;
        if (shown) { update(); panel.requestUpdate(); }
    }

    return {
        widget: panel,
        update,
        setVisible(on) {
            shown = Boolean(on);
            sync();
        },
        dispose() {
            owner.running = false;
            panel.destroy();
        },
    };
}
