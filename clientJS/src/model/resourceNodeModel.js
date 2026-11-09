import { Emitter } from '../core/emitter.js';
import * as read from './read.js';

// A gatherable world object (tree, ore vein...). `available` flips false while it is depleted. Event: 'changed'.
export class ResourceNodeModel extends Emitter {
    constructor() {
        super();
        this.id = 0;
        this.templateId = 0;
        this.name = '';
        this.available = true;
        this.pos = { x: 0, y: 0 };
        /** Same art-token layers as NpcModel; '' until generated (the view then draws a plain disc). */
        this.imageLink = '';
        this.blobLink = '';
        this.ringLink = '';
        /** ResourceNodeTemplate.EffectiveSize: sprite height and click-hit radius (server sends >= 72). */
        this.size = 72;
    }

    static fromSpawn(p) {
        const m = new ResourceNodeModel();
        m.id = read.intId(p.objectId ?? 0);
        m.templateId = Math.trunc(read.num(p, 'templateId', 0));
        m.name = read.text(p, 'name');
        m.available = read.flag(p, 'available', true);
        m.pos = read.vec(p.pos);
        m.imageLink = read.text(p, 'imageLink');
        m.blobLink = read.text(p, 'blobLink');
        m.ringLink = read.text(p, 'ringLink');
        const sz = read.num(p, 'size', 0);
        m.size = sz > 0 ? sz : 72;
        return m;
    }

    setAvailable(value) {
        this.available = value;
        this.emit('changed');
    }
}
