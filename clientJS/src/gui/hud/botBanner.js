// The "let the Telegram bot write to you" prompt in its two looks, both drawn in the canvas (D21). What they say and when they show is decided by the
// controller (app/controllers/botBannerController.js, DECISIONS.md D6 of the bot engagement build); this file only draws `controller.view()` and `controller.quest()`.
//   1. The STRIP: a translucent HUD panel across the top of the safe area with a short Russian text and one or two buttons ("allow" -> Telegram's write-access
//      popup, "open bot" -> the bot's Start link). Pressing any of them turns it into the quest entry (until the next launch).
//   2. The QUEST ENTRY: a quest-tracker-looking row ("Allow the bot to send messages"), mounted FIRST in the HUD quest tracker (questTracker.pin); a tap on it asks
//      again. It is the only tappable row of the tracker (the quest rows never take pointers).
//
//   const prompt = createBotBanner({ controller, onEntryChange });   prompt.widget (the strip)   prompt.entry { widget, setWidth(w), setGlass(on) }
//   prompt.sync()   prompt.dispose()      `onEntryChange()` runs when the quest entry appears or goes (the tracker lays itself out again)
//   strip.widget.fit(width) -> height     the HUD layout (hud/index.js) gives the strip the safe-area width and gets its height back, then places it at the
//                                         top of the safe area and moves the rest of the HUD below it: the strip never covers a HUD piece or the hotbar.
// Built from the HUD's own pieces: a FramePanel (padding, the height follows the content) holding either a HeadRow (wide, a landscape window: the text on
// the left wrapping to the room the buttons leave, the buttons on the right, one row) or a column (narrow, an upright phone: the text across, the
// buttons centred under it). It swallows pointers inside its own rectangle only (a tap on it must not walk the character).

import { Flow } from '../core/widget.js';
import { Label } from '../render/label.js';
import { Button } from '../render/button.js';
import { textStyle, palette, metrics } from '../core/theme.js';
import { FramePanel, HeadRow } from './framePanel.js';
import { createBinds } from './binds.js';
import { TrackerNote } from './questTracker.js';

const PAD = 8;
const GAP = 8;
/** The inner width (UI px) from which the text and the buttons share one row. */
const ROW_MIN_INNER = 480;

class BotStrip extends FramePanel {
    constructor({ onAllow, onOpenBot }) {
        super({ style: 'hud', padding: PAD, gap: GAP, name: 'BotBanner' });
        this.label = new Label({ text: '', style: textStyle({ size: metrics.fsSm, color: palette.textHud, align: 'left' }), maxW: 300, maxLines: 3 });
        this.allowButton = new Button({ text: '', kind: 'primary', onTap: onAllow });
        this.openButton = new Button({ text: '', onTap: onOpenBot });
        this.head = new HeadRow({ left: this.label, right: [this.allowButton, this.openButton], gap: GAP, lines: 2, name: 'BotHead' });
        // A FIXED width (the panel's column stretches it to the inner width), so `justify` has a main size to centre the buttons in.
        this.buttonRow = new Flow({ dir: 'row', gap: GAP, align: 'center', justify: 'center', w: 1, name: 'BotButtons' });
        this._wide = true;
        this.col.add(this.head);
        this.visible = false;
    }

    /** The shown buttons, in order. */
    buttons() {
        return [this.allowButton, this.openButton].filter((b) => b.visible);
    }

    /** Wide: the HeadRow owns the text and the buttons. Narrow: the panel's column holds the text, then the row of buttons (`add` moves a widget). */
    _setWide(wide) {
        if (wide === this._wide) return;
        this._wide = wide;
        this.col.removeAll();
        if (wide) {
            this.head.add(this.label, this.allowButton, this.openButton);
            this.col.add(this.head);
        } else {
            this.buttonRow.add(this.allowButton, this.openButton);
            this.col.add(this.label, this.buttonRow);
        }
    }

    /** Lays the content out for `width` (UI px) and returns the strip's height (the panel measures its own). */
    fit(width) {
        const inner = Math.max(40, width - PAD * 2);
        this._setWide(inner >= ROW_MIN_INNER);
        if (!this._wide) this.label.setMaxWidth(inner, 3); // the HeadRow sets the wide text's room itself
        this.setWidth(width);
        // The children learn their width while arranging and the text wraps to it: the second pass measures the settled sizes.
        this.layoutTree();
        this.layoutTree();
        return this.h;
    }

    onDestroy() {
        // Whichever of the two holders is not in the tree (and so was not destroyed with it) is empty; drop it too.
        this.head.destroy();
        this.buttonRow.destroy();
    }
}

export function createBotBanner({ controller, onEntryChange = null }) {
    const binds = createBinds();
    const widget = new BotStrip({ onAllow: () => controller.requestAllow(), onOpenBot: () => controller.openBot() });
    const questWidget = new TrackerNote({ onTap: () => controller.activateQuest() });
    const entry = questWidget.entry();

    function sync() {
        const v = controller.view();
        if (v.show) {
            widget.label.setText(v.text);
            widget.allowButton.setText(v.allowLabel);
            widget.openButton.setText(v.openBotLabel);
        }
        widget.allowButton.visible = v.show && v.allow;
        widget.openButton.visible = v.show && v.openBot;
        widget.visible = v.show;
        widget.invalidate();
        const q = controller.quest();
        const entryChanged = questWidget.visible !== q.show;
        if (q.show) questWidget.label.setText(q.text);
        questWidget.visible = q.show;
        questWidget.invalidate();
        if (entryChanged && onEntryChange) onEntryChange();
    }

    binds.on(controller, 'changed', sync);
    sync();
    return {
        widget, entry, sync,
        dispose() {
            binds.dispose();
            widget.destroy();
            questWidget.destroy();
        },
    };
}
