import { nothingToUseText } from '../../logic/itemUseText.js';
import { intId } from '../../model/read.js';

/**
 * Using a bag item: the quick-use key and (through the same method) anything else that wants "use whatever is usable". The Use button
 * and a double-click send a known stack with `commands.useItem` directly; this adds the choice of WHICH stack. The server decides every
 * use (cooldown, full HP, dead): what comes back is ItemUsed / ItemUseRejected (the player handlers). Port of item_use_controller.gd.
 */
export class ItemUseController {
    /**
     * @param {import('../../model/gameState.js').GameState} state
     * @param {import('../../net/commands.js').GameCommands} commands
     * @param {{now: () => number}} clock  the server clock
     */
    constructor(state, commands, clock) {
        this._state = state;
        this._commands = commands;
        this._clock = clock;
    }

    /** Q: the first usable stack (InventoryModel.quickUseItem), or a flash line when the bag holds none. Returns whether a request went out. */
    useFirstUsable() {
        const item = this._state.inventory.quickUseItem(this._clock.now());
        if (item === null) {
            this._state.hotbar.flash(nothingToUseText());
            return false;
        }
        return this._commands.useItem(intId(item.objectId ?? 0));
    }
}
