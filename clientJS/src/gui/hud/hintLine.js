// The onboarding hint row: ONE line of text in a HUD panel right above the hotbar (the toast stack sits above it). It shows whatever the hint
// director put into state.hints (model/hintStore.js: 'hint_shown'(id, text) / 'hint_ended') and hides when that ends: the timing (ttl, the
// player doing the thing) is the director's, this only draws. It never takes a pointer. Port of ui/hud/hint_line_view.gd.
//
//   const line = createHintLine({ hints: state.hints });     mount line.widget in the HUD layout (gui/hud/index.js places it)
//   line.setSpan(px)      the widest the row may be (UI px); a longer text wraps to up to MAX_LINES lines instead of widening the row
//   line.text()           what the row says now ('' while hidden)      line.isShown()      line.dispose()

import { Label } from '../render/label.js';
import { textStyle, palette, metrics } from '../core/theme.js';
import { createBinds } from './binds.js';
import { LabelPanel } from './framePanel.js';

/** The row never grows wider than this (Godot's HintLine max_width), however much room there is. */
export const MAX_WIDTH = 900;
const MIN_WIDTH = 140;
const MAX_LINES = 3;
const PAD_X = 10;
const PAD_Y = 4;
const TEXT = textStyle({ size: metrics.fs, color: palette.gold, align: 'center' });

export function createHintLine({ hints }) {
    const binds = createBinds();
    const label = new Label({ text: '', style: TEXT, maxW: MAX_WIDTH - PAD_X * 2, maxLines: MAX_LINES });
    const widget = new LabelPanel({ style: 'hud', label, padX: PAD_X, padY: PAD_Y, name: 'HintLine' });
    widget.visible = false;

    function show(text) {
        label.setText(text);
        widget.visible = text !== '';
        widget.invalidate();
    }

    function hide() {
        widget.visible = false;
        widget.invalidate();
    }

    binds.on(hints, 'hint_shown', (_id, text) => show(String(text)));
    binds.on(hints, 'hint_ended', hide);
    if (hints.showing() !== '') show(hints.showingText());

    return {
        widget, label,
        setSpan(px) {
            const w = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(px)));
            label.setMaxWidth(w - PAD_X * 2, MAX_LINES);
        },
        text: () => (widget.visible ? label.text : ''),
        isShown: () => widget.visible,
        dispose() {
            binds.dispose();
            widget.destroy();
        },
    };
}
