// The in-game windows drawn inside the Pixi canvas (D21): inventory, merchant, crafting, gossip, quest dialogue, quest log, journal, settings and
// the shared confirm prompt. Port of ui/windows/index.js onto the gui toolkit; it sends only commands and reads only models.
//
//   const windows = mountWindowsGui({ gui, state, session, commands, controllers, hudEvents });
//   windows.open('inventory' | 'quests' | 'journal' | 'settings' | 'shop' | 'craft' | 'gossip' | 'questDialogue')   open one (the model windows from the
//                                       data their model holds right now; opening an open window rebuilds it)
//   windows.toggle(name)                what the HUD buttons do
//   windows.closeAll()                  every window and the confirm prompt
//   windows.dispose()
//   windows.manager / windows.confirm / windows.windows { inventory, shop, craft, gossip, questDialogue, questLog, journal, settings }
//
// What opens what: hudEvents 'openWindow'('inventory' | 'quests' | 'journal' | 'settings') toggles, 'openAutoQuest'(questId) opens the offer of an auto quest; the models open the rest the way
// app/handlers/dialogHandlers.js feeds them (shop.opened, craft.opened, gossip.opened, quest.dialogue_changed). 'windows_close_requested' and
// 'reset_done' close everything. `session.config.staticBase` is where quest scene art comes from; `loadImage(link)` (-> ImageBitmap | canvas) can
// replace the fetch (tests, demos); `clock` ({ now() } in server ms, default session.clock) times the inventory's Use button cooldown. `controllers` is accepted for symmetry with the HUD and unused: windows never talk to a controller.
//
// Windows are exclusive and modal (gui.modal: scrim, Escape, tap outside, held pointers released on open).

import { assetUrl, fetchBitmap } from '../../net/assets.js';
import { createWindowManager } from './frame.js';
import { createConfirm } from './confirm.js';
import { createInventoryWindow } from './inventory.js';
import { createShopWindow } from './shop.js';
import { createCraftWindow } from './craft.js';
import { createJournalWindow } from './journal.js';
import { createGossipWindow } from './gossip.js';
import { createQuestDialogueWindow } from './questDialogue.js';
import { createQuestLogWindow } from './questLog.js';
import { createSettingsWindow } from './settings.js';

export function mountWindowsGui({ gui, state, session = null, commands, controllers = null, hudEvents = null, loadImage = null, clock = null }) {
    const offs = [];
    const theClock = clock || (session && session.clock) || { now: () => Date.now() }; // the server clock: the Use button's cooldown countdown
    const staticBase = (session && session.config && session.config.staticBase) || '';
    const imageLoader = loadImage || ((link) => fetchBitmap(assetUrl(staticBase, link)));
    const manager = createWindowManager({ gui });
    const confirm = createConfirm({ gui, scrap: manager.scrap });
    const ctx = { gui, state, commands, manager, confirm, clock: theClock };
    const inventory = createInventoryWindow(ctx);
    const shop = createShopWindow(ctx);
    const craft = createCraftWindow(ctx);
    const gossip = createGossipWindow(ctx);
    const questDialogue = createQuestDialogueWindow({ ...ctx, loadImage: imageLoader });
    const questLog = createQuestLogWindow(ctx);
    const journal = createJournalWindow(ctx);
    const settings = createSettingsWindow(ctx);

    const byName = {
        inventory: inventory.win,
        quests: questLog.win,
        journal: journal.win,
        settings: settings.win,
        shop: shop.win,
        craft: craft.win,
        gossip: gossip.win,
        questDialogue: questDialogue.win,
    };

    // The model windows open from the data their model holds right now.
    const shows = { shop: shop.show, craft: craft.show, gossip: gossip.show, questDialogue: questDialogue.show };

    function closeAll() {
        confirm.close();
        manager.closeAll();
    }

    if (hudEvents) {
        offs.push(hudEvents.on('openWindow', (name) => { if (byName[name]) byName[name].toggle(); }));
        offs.push(hudEvents.on('openAutoQuest', (questId) => questDialogue.showAuto(questId)));
    }
    offs.push(state.on('windows_close_requested', closeAll));
    offs.push(state.on('reset_done', closeAll));

    const parts = [inventory, shop, craft, gossip, questDialogue, questLog, journal, settings];
    return {
        manager,
        confirm,
        windows: { inventory, shop, craft, gossip, questDialogue, questLog, journal, settings },
        open(name) {
            if (shows[name]) shows[name]();
            else if (byName[name]) byName[name].open();
        },
        toggle(name) {
            if (byName[name]) byName[name].toggle();
        },
        closeAll,
        dispose() {
            offs.forEach((off) => off());
            closeAll();
            for (const part of parts) part.dispose();
            manager.dispose();
        },
    };
}
