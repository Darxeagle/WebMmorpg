// Bottom-right controls: the two auto-mode buttons, and the guest's log-in reminder. Ports of ui/hud/controlsPanel.js.
//
//   createControlsPanel({ controls })   "Auto-attack" / "Auto-battle": two round icon buttons (the look and size of the other menu buttons, the name is the
//       tooltip) as a radio group over `state.controls` (pressing the lit one turns it off) that
//       mirrors the model, so the Settings window, a stored preference or the server move them too. Both always show (ControlSettings.showsMode), in
//       the mouse scheme and the joystick scheme alike. A press is read on pointer DOWN (as in the DOM), so a
//       second finger works while the first one holds the stick. The row hides when neither shows.
//   createGuestNag({ state, events })   the reminder for an unlinked guest: a quest-tracker-looking row, "Log in to save your progress", pinned in the HUD quest
//       tracker like the bot prompt (hud/index.js); a tap on it -> 'link_account'.

import { Flow } from '../core/widget.js';
import { Button } from '../render/button.js';
import { textStyle, palette, metrics } from '../core/theme.js';
import { AutoMode, labelOf } from '../../model/controlSettings.js';
import { t } from '../../i18n/index.js';
import { createBinds } from './binds.js';
import { TrackerNote } from './questTracker.js';

/** A button that acts on the pointer DOWN (the router's onTap would wait for the release). */
class PressButton extends Button {
    constructor(o) {
        super({ ...o, onTap: null });
        this._onPress = o.onPress || null;
    }

    onPointerDown(e) {
        const taken = super.onPointerDown(e);
        if (this.enabled && !(e.type === 'mouse' && e.button !== 0) && this._onPress) this._onPress(e);
        return taken;
    }
}

const ICON_STYLE = textStyle({ size: Math.round(metrics.fs * 1.3), color: palette.textHud });
/** The glyph of a mode's round button (the menu's Bag and Quests use glyphs too). */
const MODE_GLYPH = { [AutoMode.ATTACK]: '\u2694', [AutoMode.BATTLE]: '\u26A1' };

export function createControlsPanel({ controls }) {
    const binds = createBinds();
    const buttons = new Map();
    const row = new Flow({ dir: 'row', gap: 6, name: 'ControlsPanel' });
    row.visible = false;
    for (const mode of [AutoMode.ATTACK, AutoMode.BATTLE]) {
        const b = new PressButton({ text: MODE_GLYPH[mode], textStyle: ICON_STYLE, pill: true, onPress: () => controls.toggleAutoMode(mode) });
        b.setSquare(true);
        b.tooltip = () => ({ name: labelOf(mode), meta: '', lines: [] });
        buttons.set(mode, b);
        row.add(b);
    }

    function sync() {
        let any = false;
        for (const [mode, b] of buttons) {
            const shown = controls.showsMode(mode);
            b.visible = shown;
            b.setLit(controls.autoMode === mode);
            any = any || shown;
        }
        row.visible = any;
    }

    binds.on(controls, 'changed', sync);
    sync();
    return {
        widget: row, buttons, sync,
        dispose() {
            binds.dispose();
            row.destroy();
        },
    };
}

export function createGuestNag({ state, events, onChange = null }) {
    const binds = createBinds();
    const note = new TrackerNote({ onTap: () => events.emit('link_account') });
    note.label.setText(t('hud.guest_nag'));
    function render() {
        const show = Boolean(state.isGuest);
        const changed = note.visible !== show;
        note.visible = show;
        if (changed && onChange) onChange();
    }
    binds.on(state, 'self_player_changed', render);
    binds.on(state, 'reset_done', render);
    render();
    return {
        widget: note, entry: note.entry(), label: note.label, render,
        dispose() {
            binds.dispose();
            note.destroy();
        },
    };
}
