import { Emitter } from '../core/emitter.js';
import { computeCooldownRemaining } from '../logic/skillUiMath.js';
import * as read from './read.js';

// Display cache of the server's `Inventory` packet. The server is authoritative; nothing is edited locally.
// Events: 'changed', 'item_used'(itemName) (ItemUsed arrived: the use went through). Port of inventory_model.gd.

export class InventoryModel extends Emitter {
    constructor() {
        super();
        /**
         * Each item: { objectId, templateId, name, description, stackable, equipSlot, count, slot, price, itemStats, use }.
         * `slot` is the EquipSlot name while equipped (such items are not in the bag), absent / '' otherwise.
         * `use` is { healHp, healPct, cooldownMs, cooldownGroup } when the item can be used, null / absent when it cannot (useOf / isUsable).
         */
        this.items = [];
        /** Every equipped item's Stats summed (see logic/statsFormat). */
        this.stats = {};
        /**
         * cooldownGroup -> { start: server ms, ms }: DISPLAY ONLY (the Use button's countdown); the server decides every use. Started by
         * ItemUsed (noteUsed), survives the Inventory resend that follows it, wiped with the session.
         */
        this.itemCooldowns = new Map();
    }

    /** Both halves of an `Inventory` packet in one change notification. */
    setAll(items, stats) {
        this.items = Array.isArray(items) ? items : [];
        this.stats = stats && typeof stats === 'object' && !Array.isArray(stats) ? stats : {};
        this.emit('changed');
    }

    setItems(items) {
        this.items = Array.isArray(items) ? items : [];
        this.emit('changed');
    }

    setStats(stats) {
        this.stats = stats && typeof stats === 'object' && !Array.isArray(stats) ? stats : {};
        this.emit('changed');
    }

    clear() {
        this.items = [];
        this.stats = {};
        this.itemCooldowns.clear();
        this.emit('changed');
    }

    /** The item's use parameters { healHp, healPct, cooldownMs, cooldownGroup }, or null when it cannot be used (an absent or null `use`). */
    static useOf(item) {
        const use = item ? item.use : null;
        return use && typeof use === 'object' && !Array.isArray(use) ? use : null;
    }

    /** An item in the bag the player may try to use: it carries use parameters and is not worn. */
    isUsable(item) {
        return InventoryModel.useOf(item) !== null && !this.isEquipped(item);
    }

    /** The bag stacks that can be used, in bag order. */
    usableItems() {
        return this.items.filter((i) => this.isUsable(i));
    }

    /**
     * The stack the quick-use key presses: the first usable one that is not cooling down, else the first usable one (the server then
     * answers "cooldown"). null when the bag holds nothing usable.
     */
    quickUseItem(serverNowMs) {
        const usable = this.usableItems();
        return usable.find((i) => this.cooldownRemainingMs(i, serverNowMs) <= 0) ?? usable[0] ?? null;
    }

    /**
     * ItemUsed: starts the cooldown of the item's group (display only) at `serverStartMs` and announces the use. 'changed' stays quiet:
     * the Use button reads the countdown every frame, and the Inventory resend follows.
     */
    noteUsed(itemName, group, cooldownMs, serverStartMs) {
        if (group !== '' && cooldownMs > 0) this.itemCooldowns.set(group, { start: serverStartMs, ms: cooldownMs });
        this.emit('item_used', itemName);
    }

    /** Milliseconds left of the cooldown the item's group is under (0 = ready, or the item has no group). */
    cooldownRemainingMs(item, serverNowMs) {
        const group = read.text(InventoryModel.useOf(item), 'cooldownGroup');
        const cd = group !== '' ? this.itemCooldowns.get(group) : undefined;
        if (!cd) return 0;
        return computeCooldownRemaining(cd.start, cd.ms, serverNowMs)?.remainingMs ?? 0;
    }

    /** The item worn in `slot` ('Weapon' | 'Armor'), or null. */
    equippedInSlot(slot) {
        return this.items.find((i) => String(i.slot ?? '') === slot) ?? null;
    }

    isEquipped(item) {
        return String(item.slot ?? '') !== '';
    }

    /** Items that sit in the bag (not equipped). */
    bagItems() {
        return this.items.filter((i) => !this.isEquipped(i));
    }
}
