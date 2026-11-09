import { Emitter } from '../core/emitter.js';
import { PlayerModel } from './playerModel.js';
import { WorldModel } from './worldModel.js';
import { TargetingState } from './targetingState.js';
import { InventoryModel } from './inventoryModel.js';
import { ShopModel } from './shopModel.js';
import { CraftModel } from './craftModel.js';
import { DiscoveryModel } from './discoveryModel.js';
import { QuestModel } from './questModel.js';
import { GossipModel } from './gossipModel.js';
import { HotbarModel } from './hotbarModel.js';
import { BuffModel } from './buffModel.js';
import { BuffCatalogModel } from './buffCatalogModel.js';
import { ChatModel } from './chatModel.js';
import { ControlSettings } from './controlSettings.js';
import { AutopilotState } from './autopilotState.js';
import { HintStore } from './hintStore.js';

// The single object every view and handler shares: all client-side models for the current character. Views subscribe
// to the models' events (render-on-change); packet handlers write into them. Nothing here draws or talks to the
// network. Port of game_state.gd.
//
// Events (names as the Godot signals):
//   'self_player_changed'(player)  the local player's model was replaced (entering the world): views re-bind to it
//   'reset_done'                   everything was wiped for a fresh session: panels close, lists empty
//   'windows_close_requested'      close every open game window (connection closed)
//
// Hook events the packet handlers emit INSTEAD of calling the Godot Session's controllers (auto-attack, stick,
// auto-battle link, map loader, app); whoever owns that part listens:
//   'combat_hit'(attackerId, targetId)             every CombatHit, after hp / target bookkeeping
//   'own_cast_started'(skillId, castStart, castEnd) the LOCAL player's cast began (stick yields, auto-attack waits)
//   'own_cast_interrupted'(skillId, reason)         the LOCAL player's cast stopped
//   'map_change_requested'(mapId)                   MapChanged: drop held input, load the map, then acceptMap(map)
//   'auto_battle_status'(payload)                   AutoBattleStatus: the Auto-battle link decides what it means
//   'session_replaced'(reason)                      the character was taken by another login: do NOT reconnect
export class GameState extends Emitter {
    /**
     * @param {object} [o]
     * @param {{getItem:Function,setItem:Function}|null} [o.storage] where the control preferences persist
     *        (localStorage-like); null = not persisted
     */
    constructor({ storage = null } = {}) {
        super();
        /** null until a character has been selected (the lobby has no PlayerModel). */
        this.selfPlayer = null;
        this.currentMapId = '';
        /** Auth state mirrored from the auth client so views can hide Logout / show the guest nag. */
        this.isGuest = false;
        /** The session came from a Telegram Mini App login: Telegram is the identity, so there is no Logout. */
        this.isTelegram = false;

        this.world = new WorldModel();
        this.targeting = new TargetingState();
        this.inventory = new InventoryModel();
        this.shop = new ShopModel();
        /** The crafting window (CraftOpen); like the shop it is wiped with the session. A new NPC window is one more StationModel here and in stations(). */
        this.craft = new CraftModel();
        /** The journal: the discovery log and the achievements (owner-only pushes, no window state); wiped with the session. */
        this.discovery = new DiscoveryModel();
        this.quest = new QuestModel();
        this.gossip = new GossipModel();
        this.hotbar = new HotbarModel();
        /** The LOCAL player's own buffs (the left-hand bar). Other actors' buffs live in world.actorBuffs. */
        this.buffs = new BuffModel();
        /** Static per-connection tooltip content, so (like the skill catalog) not reset between characters. */
        this.buffCatalog = new BuffCatalogModel();
        this.chat = new ChatModel();
        /**
         * How the player drives the character. The player's own preference, so it survives beginSession / endSession;
         * only Auto-battle is dropped there (ControlSettings.dropBattle).
         */
        this.controls = new ControlSettings(storage);
        /** What the auto mode is doing, for the HUD badge. Runtime only. */
        this.autopilot = new AutopilotState();
        /**
         * The onboarding hints of the character in play: which were shown (stored per character on this device), the on/off switch and the one on
         * screen. Bound to the character's stored record by beginSession, unbound by endSession; the hint director (app/hintDirector.js) writes it.
         */
        this.hints = new HintStore(storage);
        /**
         * True while the joystick (on-screen stick or WASD) is steering the character: set by the stick controller. A
         * ground right-click does not walk then, and the move marker stays hidden.
         */
        this.stickDriving = false;
    }

    isInGame() {
        return this.selfPlayer != null;
    }

    /** Every NPC station window's model (merchant, crafting): wiped by beginSession and closeWindows. */
    stations() {
        return [this.shop, this.craft];
    }

    /** Fresh start for entering the world with `characterId`. */
    beginSession(characterId) {
        this.world.clear();
        this.targeting.clearInteract();
        this.targeting.clearTarget();
        this.hotbar.clear();
        this.buffs.clear();
        this.inventory.clear();
        for (const station of this.stations()) station.clear();
        this.discovery.clear();
        this.quest.clearDialogue();
        this.quest.clearLog();
        this.quest.clearAutoOffers();
        this.gossip.clear();
        this.chat.clear();
        this._resetDriving();
        this.currentMapId = '';
        this.hints.bind(characterId);
        this.selfPlayer = new PlayerModel(characterId);
        this.emit('self_player_changed', this.selfPlayer);
        this.emit('reset_done');
    }

    /**
     * Closes every game window. The ones with server-fed models close through their model's 'closed' event; the rest
     * (inventory, quest log, settings) have no model-side open state, so the HUD closes every window on
     * 'windows_close_requested'.
     */
    closeWindows() {
        for (const station of this.stations()) station.clear();
        this.quest.clearDialogue();
        this.gossip.clear();
        this.emit('windows_close_requested');
    }

    /** Leaving the world (logout / back to the lobby). */
    endSession() {
        this.hints.unbind();
        this.selfPlayer = null;
        this.world.clear();
        this.targeting.clearInteract();
        this.targeting.clearTarget();
        this._resetDriving();
        this.emit('reset_done');
    }

    // Auto-battle never carries over a world entry / exit; the stick and the badge start clean.
    _resetDriving() {
        this.controls.dropBattle();
        this.stickDriving = false;
        this.autopilot.reset();
    }

    /**
     * Resolves a moving / combat actor by the server's id-sign convention (negative = NPC). Players other than self are
     * created on demand (their first packet may be a move / combat event rather than a PlayerSpawn); NPCs only ever
     * come from NpcSpawn so an unknown NPC id returns null.
     */
    resolveMover(id) {
        if (this.selfPlayer && id === this.selfPlayer.id) return this.selfPlayer;
        if (id < 0) return this.world.npcs.get(id) ?? null;
        return this.world.getOrCreatePlayer(id);
    }

    /** Lookup without resolveMover's create-on-demand side effect (a selected id always already exists). */
    resolveEntity(id) {
        if (this.selfPlayer && id === this.selfPlayer.id) return this.selfPlayer;
        if (id < 0) return this.world.npcs.get(id) ?? null;
        return this.world.otherPlayers.get(id) ?? null;
    }

    /**
     * The map loader's landing: sets the world's map only if the character is still on that map (the load is async and
     * the character may have moved on). Returns whether the map was accepted.
     */
    acceptMap(map) {
        if (this.currentMapId !== map.mapId) return false;
        this.world.setMap(map);
        return true;
    }
}
