import { ActorModel } from './actorModel.js';
import * as read from './read.js';
import { isValidSetId, parseLook } from '../world/spriteLook.js';

/** NpcSpawn `kind` of the only NPCs that can be fought (the rest are Civilian / Merchant / Guard). */
export const KIND_MONSTER = 'Monster';

// One NPC as described by NpcSpawn. Negative ids are NPCs, positive are players (server convention). Port of npc_model.gd.
export class NpcModel extends ActorModel {
    constructor(id = 0, name = '') {
        super(id, name);
        /** 'Monster' | 'Civilian' | 'Merchant' | 'Guard' ('' if the server omitted it). */
        this.kind = '';
        /** Only meaningful for 'Monster': aggressive monsters render red, neutral ones yellow. */
        this.canAggro = false;
        /** Flavor text (NpcTemplate.InspectText), shown by the target panel. */
        this.description = '';
        /** Art-token layers; '' until that NPC's art exists (the view then draws a plain disc). ringLink is not drawn. */
        this.imageLink = '';
        this.blobLink = '';
        this.ringLink = '';
        /** NpcParams.EffectiveSize: target sprite height and this NPC's click-hit radius (server sends >= 72). */
        this.size = 72;
        /** 'GoldExclamation' | 'GrayExclamation' | 'GoldQuestion' | 'GrayQuestion' or '' for none (server-decided). */
        this.questIndicator = '';
        /** The NpcTemplate id (informational). */
        this.templateId = 0;
        /** The animated sprite set the server draws this NPC from (NpcSpawn `sprite.set`, a set id; '' = none: the static art stays unless the sprite index maps its imageLink to a set)
         *  and how it differs from the set as made (`sprite` numbers: {scale, brightness, contrast, hue}, null = none). */
        this.spriteSetId = '';
        this.spriteLook = null;
    }

    isMonster() {
        return this.kind === KIND_MONSTER;
    }

    /**
     * Dead but still lying there: the server keeps a killed NPC in the world (hp 0) for its corpse time and sends NpcDespawn only after it.
     * NpcSpawn of a body that comes into view later carries hp 0 too. Not targetable, no plates, drawn grey.
     */
    get isCorpse() {
        return this.hp <= 0;
    }

    static fromSpawn(p) {
        const npc = new NpcModel();
        npc.id = read.intId(p.objectId ?? 0);
        npc.name = read.text(p, 'name');
        npc.hp = read.num(p, 'hp', 1);
        npc.maxHp = read.num(p, 'maxHp', 1);
        npc.level = Math.trunc(read.num(p, 'level', 1));
        npc.templateId = Math.trunc(read.num(p, 'templateId', 0));
        npc.kind = read.text(p, 'kind');
        npc.canAggro = read.flag(p, 'canAggro');
        npc.description = read.text(p, 'description');
        npc.imageLink = read.text(p, 'imageLink');
        npc.blobLink = read.text(p, 'blobLink');
        npc.ringLink = read.text(p, 'ringLink');
        const sz = read.num(p, 'size', 0);
        npc.size = sz > 0 ? sz : 72;
        npc.questIndicator = read.text(p, 'questIndicator');
        if (p.sprite && isValidSetId(p.sprite.set)) {
            npc.spriteSetId = p.sprite.set;
            npc.spriteLook = parseLook(p.sprite);
        }
        if (p.isMoving) {
            npc.pos = read.vec(p.start);
            npc.setMove(read.vec(p.start), read.vec(p.dest), read.num(p, 'startTime'), read.num(p, 'arrivalTime'),
                read.optVec(p.finalDest));
        } else {
            npc.pos = read.vec(p.pos);
        }
        return npc;
    }
}
