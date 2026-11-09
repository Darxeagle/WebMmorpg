// The developer counter (`?counter=1`, hidden for players) drawn IN the gui (it replaces the DOM one of perf/fpsCounter.js while the gui is active): one Label, top centre, updated
// twice a second by the gui's own update list. Same text as the DOM counter (formatCounter), e.g. `59 fps 16.7ms | x2.6 | tiles 14 | ent 37/52 | F2`.
// Without `?counter=1` it never shows (counterWanted). A frame that failed to render turns the text orange.
//
//   const fps = createFps({ layer, renderer, extras, query });    fps.update()   fps.setVisible(bool)   fps.dispose()
//   extras(): optional, returns { entDrawn, entTotal } (the draw-list builder's numbers; the renderer does not know them)

import { Label } from '../render/label.js';
import { textStyle } from '../core/theme.js';
import { formatCounter, counterWanted } from '../../perf/fpsCounter.js';
import { LabelPanel } from './framePanel.js';

export const UPDATE_MS = 500;
const MONO = 'ui-monospace, Menlo, Consolas, monospace';
const NORMAL = textStyle({ size: 11, color: 0xe8e2d0, font: MONO });
const FAILING = textStyle({ size: 11, color: 0xff9e80, font: MONO });

class FpsPanel extends LabelPanel {
    constructor(owner, o) {
        super(o);
        this.owner = owner;
        this._acc = 0;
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

export function createFps({ layer = null, renderer, extras = null, query = null }) {
    const wanted = counterWanted(query);
    const owner = { running: false, update: () => update() };
    const label = new Label({ text: '-- fps', style: NORMAL });
    const panel = new FpsPanel(owner, { style: 'hudDim', label, padX: 6, padY: 1, name: 'Fps' });
    panel.setAnchor('top', { to: 'safe', dy: 2 });
    panel.visible = false;
    if (layer) layer.add(panel);
    let shown = true;
    let failing = false;

    function update() {
        const s = renderer.stats();
        const x = extras ? extras() : null;
        label.setText(formatCounter({
            fps: s.fps, frameMs: s.frameAvg, scale: s.scale, tiles: s.tilesDrawn,
            entDrawn: x ? x.entDrawn : undefined, entTotal: x ? x.entTotal : undefined, failed: renderer.framesFailed,
        }));
        const f = renderer.framesFailed > 0;
        if (f !== failing) {
            failing = f;
            label.setStyle(f ? { color: FAILING.color } : { color: NORMAL.color });
        }
    }

    function sync() {
        const on = wanted && shown;
        panel.visible = on;
        owner.running = on;
        if (on) { update(); panel.requestUpdate(); }
    }

    return {
        widget: panel, label, wanted, update,
        /** Shows / hides the counter (the HUD does it with its active flag); Without `?counter=1` it stays hidden whatever you pass. */
        setVisible(on) {
            shown = Boolean(on);
            sync();
        },
        isVisible: () => panel.visible,
        dispose() {
            owner.running = false;
            panel.destroy();
        },
    };
}
