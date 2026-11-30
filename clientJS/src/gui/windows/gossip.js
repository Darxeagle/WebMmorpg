// An NPC's gossip menu (port of ui/windows/gossip.js, Godot gossip_modal.gd): a greeting and one row per thing you can do with them (take a quest,
// shop), each with its quest-indicator glyph. There is deliberately no "back to the list" affordance: picking a row sends the matching
// command and the answer opens the matching window; clicking the NPC again reopens the menu. When the menu would hold nothing to choose
// (a quest ready to hand in, or a single quest on offer and no shop or crafting), the menu is skipped and that quest's window opens at once.

import { intId } from '../../model/read.js';
import { column, note, text, TEXT, ListRow } from './parts.js';
import { t } from '../../i18n/index.js';

export function createGossipWindow({ state, commands, manager }) {
    const gossip = state.gossip;
    const offs = [];
    const win = manager.createWindow({ id: 'gossip', title: t('common.npc'), build: (w, innerW) => build(innerW) });

    // Kinds this client can act on. Rows of any other kind (a newer server's) are not shown at all.
    const KNOWN_KINDS = new Set(['Quest', 'Merchant', 'Craft']);
    const isKnown = (option) => KNOWN_KINDS.has(String(option.kind ?? ''));

    function select(option) {
        if (gossip.npcId == null) return;
        switch (String(option.kind ?? '')) {
            case 'Quest': commands.talkToNpc(gossip.npcId, intId(option.questId ?? 0)); break;
            case 'Merchant': commands.openShop(gossip.npcId); break;
            case 'Craft': commands.openCraft(gossip.npcId); break;
            default: break;
        }
    }

    /**
     * The row to open without showing the menu, or null for a menu. A quest ready to hand in (gold "?") goes first, whatever else the NPC offers;
     * otherwise a lone quest available to you now (gold "!"), when the NPC has no shop or crafting to choose between and no other row but quests
     * not yet open to you (gray).
     */
    function directOption(options) {
        const quests = options.filter((o) => String(o.kind ?? '') === 'Quest');
        const ready = quests.find((o) => o.indicator === 'GoldQuestion');
        if (ready) return ready;
        const others = options.filter((o) => String(o.kind ?? '') !== 'Quest');
        const open = quests.filter((o) => o.indicator === 'GoldExclamation');
        if (others.length === 0 && open.length === 1) return open[0];
        return null;
    }

    function build(innerW) {
        const body = column(innerW, 10);
        if (gossip.greetingText !== '') body.add(text(gossip.greetingText, innerW, TEXT.dim));
        const list = column(innerW, 6);
        const options = gossip.options.filter(isKnown);
        if (options.length === 0) list.add(note(t('window.gossip.empty'), innerW));
        for (const option of options) {
            list.add(new ListRow({
                w: innerW,
                text: String(option.name ?? ''),
                actionText: t('window.gossip.select'),
                indicator: option.indicator,
                onAction: () => select(option),
            }));
        }
        body.add(list);
        return body;
    }

    function show() {
        win.setTitle(gossip.npcName !== '' ? gossip.npcName : t('common.npc'));
        win.open();
    }

    offs.push(gossip.on('opened', () => {
        const direct = directOption(gossip.options.filter(isKnown));
        if (!direct) return show();
        win.close();
        select(direct);
    }));
    offs.push(gossip.on('closed', () => win.close()));

    return { win, show, dispose: () => offs.forEach((off) => off()) };
}
