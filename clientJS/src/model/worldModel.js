import { Emitter } from '../core/emitter.js';
import { PlayerModel } from './playerModel.js';
import { BuffModel } from './buffModel.js';

export const KIND_PLAYER = 'player';
export const KIND_NPC = 'npc';
export const KIND_ITEM = 'item';
export const KIND_NODE = 'node';
export const KIND_PROJECTILE = 'projectile';
export const KIND_SKILLSHOT = 'skillshot';

// Everything in view of the local player: other players, NPCs, loot, resource nodes, in-flight shots, the per-actor
// buff rows and the active map. The world view listens to the events below and spawns / frees one sprite per entity,
// so nothing here knows about rendering. Port of world_model.gd.
//
// Events:
//   'entity_added'(kind, model)   'entity_removed'(kind, id)   'entities_cleared'
//   'map_changed'(map)
//   'ground_indicator_added'({ x, y, radius, expiresAt })   server-confirmed ground AoE decal
//   'effect_burst_added'({ x, y, radius, color, expiresAt, durationMs })   skill impact flash (color = CSS string)
export class WorldModel extends Emitter {
    constructor() {
        super();
        // All collections are Maps keyed by the (numeric) object id; iteration is in insertion order.
        this.otherPlayers = new Map();
        this.npcs = new Map();
        this.groundItems = new Map();
        this.resourceNodes = new Map();
        this.projectiles = new Map();
        this.skillshots = new Map();
        /** actorId -> BuffModel. Separate from GameState.buffs (the local player's own bar); feeds the target panel. */
        this.actorBuffs = new Map();
        /** The active MapModel (null until the loader hands one over). */
        this.map = null;
    }

    // --- spawn / despawn ---

    addNpc(npc) {
        this.npcs.set(npc.id, npc);
        this.emit('entity_added', KIND_NPC, npc);
    }

    removeNpc(id) {
        if (this.npcs.delete(id)) this.emit('entity_removed', KIND_NPC, id);
        this.actorBuffs.delete(id);
    }

    /** The other player with this id, created on demand (a move / combat packet can precede PlayerSpawn). */
    getOrCreatePlayer(id, name = '') {
        let pm = this.otherPlayers.get(id);
        if (!pm) {
            pm = new PlayerModel(id, name);
            this.otherPlayers.set(id, pm);
            this.emit('entity_added', KIND_PLAYER, pm);
        }
        if (name !== '') pm.name = name;
        return pm;
    }

    removePlayer(id) {
        if (this.otherPlayers.delete(id)) this.emit('entity_removed', KIND_PLAYER, id);
        this.actorBuffs.delete(id);
    }

    addGroundItem(item) {
        this.groundItems.set(item.id, item);
        this.emit('entity_added', KIND_ITEM, item);
    }

    removeGroundItem(id) {
        if (this.groundItems.delete(id)) this.emit('entity_removed', KIND_ITEM, id);
    }

    addResourceNode(node) {
        this.resourceNodes.set(node.id, node);
        this.emit('entity_added', KIND_NODE, node);
    }

    removeResourceNode(id) {
        if (this.resourceNodes.delete(id)) this.emit('entity_removed', KIND_NODE, id);
    }

    addProjectile(p) {
        this.projectiles.set(p.id, p);
        this.emit('entity_added', KIND_PROJECTILE, p);
    }

    removeProjectile(id) {
        if (this.projectiles.delete(id)) this.emit('entity_removed', KIND_PROJECTILE, id);
    }

    addSkillshot(s) {
        this.skillshots.set(s.id, s);
        this.emit('entity_added', KIND_SKILLSHOT, s);
    }

    removeSkillshot(id) {
        if (this.skillshots.delete(id)) this.emit('entity_removed', KIND_SKILLSHOT, id);
    }

    /** Projectiles have no despawn packet of their own, so a map change drops any in-flight shot from the old map. */
    clearProjectiles() {
        for (const id of [...this.projectiles.keys()]) this.removeProjectile(id);
    }

    /** Fresh start (entering the world): everything goes, including buffs. */
    clear() {
        this.otherPlayers.clear();
        this.npcs.clear();
        this.groundItems.clear();
        this.resourceNodes.clear();
        this.projectiles.clear();
        this.skillshots.clear();
        this.actorBuffs.clear();
        this.emit('entities_cleared');
    }

    setMap(newMap) {
        this.map = newMap;
        this.emit('map_changed', newMap);
    }

    addGroundIndicator(x, y, radius, expiresAt) {
        this.emit('ground_indicator_added', { x, y, radius, expiresAt });
    }

    addEffectBurst(x, y, radius, color, expiresAt, durationMs) {
        this.emit('effect_burst_added', { x, y, radius, color, expiresAt, durationMs });
    }

    // --- buffs ---

    /** Get-or-create so a view can subscribe to an actor's buff row before its first BuffApplied arrives. */
    buffsFor(actorId) {
        let b = this.actorBuffs.get(actorId);
        if (!b) {
            b = new BuffModel();
            this.actorBuffs.set(actorId, b);
        }
        return b;
    }
}

WorldModel.KIND_PLAYER = KIND_PLAYER;
WorldModel.KIND_NPC = KIND_NPC;
WorldModel.KIND_ITEM = KIND_ITEM;
WorldModel.KIND_NODE = KIND_NODE;
WorldModel.KIND_PROJECTILE = KIND_PROJECTILE;
WorldModel.KIND_SKILLSHOT = KIND_SKILLSHOT;
