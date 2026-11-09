import { Emitter } from '../core/emitter.js';
import * as read from './read.js';

// An NPC's gossip menu (NpcGossip): a greeting plus the list of things you can do with them.
// Events: 'opened', 'closed' (fired by clear()). Port of gossip_model.gd.
export class GossipModel extends Emitter {
    constructor() {
        super();
        this.npcId = null;
        this.npcName = '';
        this.greetingText = '';
        /** Each: { kind: 'Quest' | 'Merchant' | 'Craft', name, questId, indicator } */
        this.options = [];
    }

    setData(p) {
        this.npcId = p.npcId == null ? null : read.intId(p.npcId);
        this.npcName = read.text(p, 'npcName');
        this.greetingText = read.text(p, 'greetingText');
        this.options = read.list(p, 'options');
        this.emit('opened');
    }

    clear() {
        this.npcId = null;
        this.npcName = '';
        this.greetingText = '';
        this.options = [];
        this.emit('closed');
    }
}
