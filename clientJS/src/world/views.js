// One View per entity in sight (retained mode, like the Godot WorldView): the registry listens to the WorldModel's spawn / despawn events and
// keeps plain arrays per kind, so the per-frame loops are index loops over arrays (no Map iteration, no allocation). A View carries the
// model plus the per-frame results the draw-list builder and the picker share (feet position, pick rect, body frame...).
import { KIND_PLAYER, KIND_NPC, KIND_ITEM, KIND_NODE, KIND_PROJECTILE, KIND_SKILLSHOT } from '../model/worldModel.js';

export class View {
    constructor(kind, id, model) {
        this.kind = kind;
        this.id = id;
        this.model = model;
        this.isSelf = false;
        // Feet, world px (this frame; the picker reads the same numbers the last frame drew).
        this.x = 0;
        this.y = 0;
        // Pick rect, foot-relative, y up: x from pickX to pickX + pickW, y from 0 to pickH.
        this.pickX = -16;
        this.pickW = 32;
        this.pickH = 72;
        this.isShot = kind === KIND_PROJECTILE || kind === KIND_SKILLSHOT;
        this.pickable = !this.isShot;
        // Body.
        this.frame = '';
        this.scale = 1;
        this.flip = false;
        this.bob = 0;
        this.tint = 0xffffff;
        this.alpha = 1;
        this.shadowR = 0;
        this.ringR = 0;
        this.ringColor = 0xffe066;
        this.showRing = false;
        this.plateHeight = 72;
        // Order bookkeeping.
        this.drawn = false;
        this.inOrder = false;
        this.d2 = 0;
        // Plate.
        this.plateAlpha = 1;
        this.levelText = '';
        this.levelNum = -1;
        this.labelText = '';
        this.labelCount = -1;
        // Art caches.
        this.artLink = null;
        this.artRec = null;
        this.setRt = null;
        this.animator = null;
        this.outline = 0;
        this.haloColor = -1;
        this.haloFrame = '';
        this.hue = -1;
        this.glyph = null;
        this.glyphPicture = false;
        this.shot = null;
    }
}

export class ViewRegistry {
    /** @param {import('../model/gameState.js').GameState} state */
    constructor(state) {
        this.state = state;
        this.npcs = [];
        this.players = []; // other players AND the local one (isSelf)
        this.items = [];
        this.nodes = [];
        this.shots = [];
        /** Picker order: npc, player, item, node. */
        this.pickLists = [this.npcs, this.players, this.items, this.nodes];
        this.self = null;
        this._off = [];
    }

    _list(kind) {
        switch (kind) {
            case KIND_NPC: return this.npcs;
            case KIND_PLAYER: return this.players;
            case KIND_ITEM: return this.items;
            case KIND_NODE: return this.nodes;
            case KIND_PROJECTILE:
            case KIND_SKILLSHOT: return this.shots;
            default: return null;
        }
    }

    /** Subscribes to the models and creates views for whatever is already there. */
    bind() {
        const { state } = this;
        const world = state.world;
        this._off.push(world.on('entity_added', (kind, model) => this.add(kind, model)));
        this._off.push(world.on('entity_removed', (kind, id) => this.remove(kind, id)));
        this._off.push(world.on('entities_cleared', () => this.clearEntities()));
        this._off.push(state.on('self_player_changed', (player) => this.setSelf(player)));
        for (const m of world.npcs.values()) this.add(KIND_NPC, m);
        for (const m of world.otherPlayers.values()) this.add(KIND_PLAYER, m);
        for (const m of world.groundItems.values()) this.add(KIND_ITEM, m);
        for (const m of world.resourceNodes.values()) this.add(KIND_NODE, m);
        for (const m of world.projectiles.values()) this.add(KIND_PROJECTILE, m);
        for (const m of world.skillshots.values()) this.add(KIND_SKILLSHOT, m);
        if (state.selfPlayer) this.setSelf(state.selfPlayer);
    }

    add(kind, model) {
        const list = this._list(kind);
        if (!list) return null;
        // A respawn of the same id replaces the old view instead of stacking a duplicate.
        this.remove(kind, model.id);
        const v = new View(kind, model.id, model);
        list.push(v);
        return v;
    }

    remove(kind, id) {
        const list = this._list(kind);
        if (!list) return;
        for (let i = 0; i < list.length; i++) {
            const v = list[i];
            if (v.id === id && !v.isSelf) {
                v.drawn = false;
                list.splice(i, 1);
                return;
            }
        }
    }

    setSelf(player) {
        if (this.self) {
            const i = this.players.indexOf(this.self);
            if (i >= 0) this.players.splice(i, 1);
            this.self = null;
        }
        if (!player) return;
        const v = new View(KIND_PLAYER, player.id, player);
        v.isSelf = true;
        v.pickable = false;
        this.players.push(v);
        this.self = v;
    }

    clearEntities() {
        this.npcs.length = 0;
        this.items.length = 0;
        this.nodes.length = 0;
        this.shots.length = 0;
        this.players.length = 0;
        if (this.self) this.players.push(this.self);
    }

    dispose() {
        for (const off of this._off) off();
        this._off.length = 0;
        this.npcs.length = 0;
        this.players.length = 0;
        this.items.length = 0;
        this.nodes.length = 0;
        this.shots.length = 0;
        this.self = null;
    }

    get count() {
        return this.npcs.length + this.players.length + this.items.length + this.nodes.length + this.shots.length;
    }
}
