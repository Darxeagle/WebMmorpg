import * as read from './read.js';

// Stationary loot lying on the ground (LootSpawn / LootDespawn). Items never move, so no interpolation.
export class GroundItemModel {
    constructor() {
        this.id = 0;
        this.templateId = 0;
        this.name = '';
        this.icon = '';
        this.stackable = false;
        this.count = 1;
        this.pos = { x: 0, y: 0 };
    }

    static fromSpawn(p) {
        const m = new GroundItemModel();
        m.id = read.intId(p.objectId ?? 0);
        m.templateId = Math.trunc(read.num(p, 'templateId', 0));
        m.name = read.text(p, 'name');
        m.icon = read.text(p, 'icon');
        m.stackable = read.flag(p, 'stackable');
        m.count = Math.trunc(read.num(p, 'count', 1));
        m.pos = read.vec(p.pos);
        return m;
    }
}
