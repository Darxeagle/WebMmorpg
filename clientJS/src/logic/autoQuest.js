import * as read from '../model/read.js';
import { t } from '../i18n/index.js';

/**
 * Auto quests: quests with no giver that the game itself offers the hero when a condition holds (`AutoQuestOffers`, model/questModel.js `autoOffers`).
 * The words of the glowing tracker row (hud/autoQuestRows.js) and of the quest window it opens (windows/questDialogue.js `showAuto`).
 */

/** The line above the quest name on the tracker row, and the title of the quest window opened from it (the window of an NPC offer is titled with the NPC). */
export const autoQuestKicker = () => t('quest.auto_kicker');

/** One row of the tracker per offered quest, in the server's order: { questId, name }. A repeated id keeps its first entry. */
export function autoQuestRows(offers) {
    const rows = [];
    const seen = new Set();
    for (const q of offers) {
        const questId = read.intId(q.questId);
        if (seen.has(questId)) continue;
        seen.add(questId);
        rows.push({ questId, name: read.text(q, 'name') });
    }
    return rows;
}
