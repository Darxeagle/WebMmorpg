import * as read from './read.js';
import { StationModel } from './stationModel.js';

// The merchant window's data (ShopOpen; the NPC id arrives as `merchantId`). 'opened' fires on every ShopOpen so the view (re)renders
// and shows itself; 'closed' is fired by clear(): the window must close. Port of shop_model.gd.
export class ShopModel extends StationModel {
    constructor() {
        super('shop', 'merchantId');
        this.npcDescription = '';
        this.gold = 0;
        /** Each: { templateId, name, price, count } */
        this.items = [];
    }

    /** The merchant's NPC id (the StationModel's `npcId`), null when closed. */
    get merchantId() {
        return this.npcId;
    }

    hasMerchant() {
        return this.hasNpc();
    }

    _readPayload(p) {
        this.npcDescription = read.text(p, 'npcDescription');
        this.gold = Math.trunc(read.num(p, 'gold', 0));
        this.items = read.list(p, 'items');
    }

    _clearPayload() {
        this.npcDescription = '';
        this.gold = 0;
        this.items = [];
    }
}
