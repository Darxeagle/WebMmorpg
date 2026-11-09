// The glowing rows of the quest tracker for the auto quests the game offers the hero by itself (AutoQuestOffers, no giver NPC): a gold-edged plate with a
// breathing halo, «Новое задание» over the quest name, pinned at the top of the tracker (questTracker.pin, like the bot prompt and the guest's "Log in"). A row
// is there exactly while its quest is in `state.quest.autoOffers` (the server sends the whole list each time); a tap asks to open the quest window.
//
//   const rows = createAutoQuestRows({ state, tracker, onOpen });    rows.rows (the pooled notes)   rows.sync()   rows.dispose()
//     onOpen(questId)   the tap: the HUD emits 'openAutoQuest' and the windows (windows/questDialogue.js `showAuto`) open the offer; the row never talks to the network.
// The rows are pooled and pinned the first time an offer needs them (the tracker has no unpin): a row with no offer is hidden and takes no room. The halo only
// animates while its row is shown.

import { Label } from '../render/label.js';
import { textStyle, palette, metrics } from '../core/theme.js';
import { autoQuestRows, AUTO_QUEST_KICKER } from '../../logic/autoQuest.js';
import { TrackerNote } from './questTracker.js';
import { Glow } from './playerStatus.js';
import { createBinds } from './binds.js';

const KICKER_STYLE = textStyle({ size: metrics.fsSm, color: palette.goldHot, bold: true });
/** The halo around a row: the tracker leaves little room beside it (the screen margin), so it is tighter than the level-up halo. */
const HALO_STYLE = { fill: palette.black, fillAlpha: 0, border: 0, borderWidth: 0, radius: 4, shadow: { blur: 9, dy: 0, alpha: 1, color: palette.goldHot } };

/** One tracker row for an offered auto quest. */
export class AutoQuestNote extends TrackerNote {
    constructor({ onTap, width }) {
        super({ onTap, width, looks: { plain: 'hudNew', glass: 'hudNewGlass' }, name: 'AutoQuestNote' });
        this.questId = null;
        this.glow = new Glow({ style: HALO_STYLE });
        this.addAt(this.glow, 0);
        this.kicker = new Label({ text: AUTO_QUEST_KICKER, style: KICKER_STYLE, maxW: Math.max(8, this.w - this.pad.l - this.pad.r), maxLines: 1 });
        this.col.addAt(this.kicker, 0);
    }

    /** The offer this row shows ({ questId, name } from logic/autoQuest.js), or null: hidden, no halo. */
    show(view) {
        this.questId = view ? view.questId : null;
        if (view) this.label.setText(view.name);
        this.visible = view !== null;
        this.glow.breathe(view !== null);
        this.invalidate();
    }

    fitWidth(w) {
        super.fitWidth(w);
        this.kicker.setMaxWidth(Math.max(8, w - this.pad.l - this.pad.r), 1);
    }

    paintGlass(on) {
        super.paintGlass(on);
        this.kicker.setStyle({ stroke: on ? palette.black : undefined });
    }
}

export function createAutoQuestRows({ state, tracker, onOpen }) {
    const binds = createBinds();
    const rows = [];

    function rowAt(i) {
        while (rows.length <= i) {
            const row = new AutoQuestNote({ onTap: () => { if (row.questId !== null) onOpen(row.questId); }, width: tracker.width() });
            rows.push(row);
            tracker.pin(row.entry());
        }
        return rows[i];
    }

    function sync() {
        const views = autoQuestRows(state.quest.autoOffers);
        views.forEach((view, i) => rowAt(i).show(view));
        for (let i = views.length; i < rows.length; i++) rows[i].show(null);
        tracker.render(); // the list shows or hides itself by whether a pinned row is up
    }

    binds.on(state.quest, 'auto_offers_changed', sync);
    sync();
    return {
        rows, sync,
        dispose() {
            binds.dispose();
            for (const row of rows) row.destroy();
        },
    };
}
