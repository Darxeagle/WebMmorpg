import { NpcModel } from '../../model/npcModel.js';
import { GroundItemModel } from '../../model/groundItemModel.js';
import { ResourceNodeModel } from '../../model/resourceNodeModel.js';
import * as read from '../../model/read.js';
import { gameRoutes, clearTarget } from './shared.js';

/**
 * Packets that create, move and remove things in the world: players, NPCs, loot, resource nodes, map changes.
 * Port of clientGodot/src/app/handlers/world_handlers.gd (payload fields checked against server PacketFactory.cs and
 * GameEventBroadcaster.cs).
 *
 * @param router  { on(type, fn(payload, envelope)) }
 * @param state   GameState
 * @param ctx     { clock, commands }
 */
export function registerWorldHandlers(router, state, ctx) {
    const on = gameRoutes(router, state);
    const world = state.world;

    on('PlayerSpawn', (p) => {
        const id = read.intId(p.objectId ?? 0);
        const target = id === state.selfPlayer.id ? state.selfPlayer : world.getOrCreatePlayer(id, read.text(p, 'name'));
        target.applySpawn(p);
    });

    on('PlayerDespawn', (p) => {
        const id = read.intId(p.objectId ?? 0);
        world.removePlayer(id);
        if (state.targeting.targetId === id) clearTarget(state, ctx.commands);
    });

    // dest is only this leg's corner of a pathfound route; finalDest the walk's end (absent -> dest). The same packet
    // answers a MoveRequest click and every MoveDir leg of the stick, for self and for everyone else in view.
    on('MoveStart', (p) => {
        const mover = state.resolveMover(read.intId(p.objectId ?? 0));
        if (mover) {
            mover.setMove(read.vec(p.start), read.vec(p.dest), read.num(p, 'startTime'), read.num(p, 'arrivalTime'),
                read.optVec(p.finalDest));
        }
    });

    on('MoveStop', (p) => {
        const mover = state.resolveMover(read.intId(p.objectId ?? 0));
        if (mover) mover.stopAt(read.vec(p.pos));
    });

    on('NpcSpawn', (p) => world.addNpc(NpcModel.fromSpawn(p)));

    on('NpcDespawn', (p) => {
        const id = read.intId(p.objectId ?? 0);
        world.removeNpc(id);
        if (state.targeting.targetId === id) clearTarget(state, ctx.commands);
    });

    // Reactive per-viewer quest icon (quest accepted / turned in / cancelled, or the viewer leveled up). `indicator` is
    // one of the server's QuestIndicator strings or null (clearing a shown icon): assigned straight through.
    on('NpcQuestIndicator', (p) => {
        const npc = world.npcs.get(read.intId(p.npcId ?? 0));
        if (npc) npc.questIndicator = read.text(p, 'indicator');
    });

    on('LootSpawn', (p) => world.addGroundItem(GroundItemModel.fromSpawn(p)));
    on('LootDespawn', (p) => world.removeGroundItem(read.intId(p.objectId ?? 0)));

    on('ResourceNodeSpawn', (p) => world.addResourceNode(ResourceNodeModel.fromSpawn(p)));
    on('ResourceNodeDespawn', (p) => world.removeResourceNode(read.intId(p.objectId ?? 0)));
    on('ResourceNodeUpdate', (p) => {
        const node = world.resourceNodes.get(read.intId(p.objectId ?? 0));
        if (node) node.setAvailable(read.flag(p, 'available', true));
    });

    // Deliberately does NOT bulk-clear players / npcs / loot / nodes (unlike entering the world). A teleport is just an
    // unusually large jump on the server's spatial grid: the old map's entities get properly despawned and the new
    // map's spawned, in whatever order the packets arrive relative to this one. Bulk-clearing here used to race those
    // spawn packets and wipe a just-arrived one with nothing left to resend it. Only projectiles are cleared: they have
    // no despawn packet, so a stale in-flight shot would keep flying.
    // Whoever owns the held input (stick, WASD) and the map loader listens to 'map_change_requested'.
    on('MapChanged', (p) => {
        world.clearProjectiles();
        clearTarget(state, ctx.commands);
        const mapId = read.text(p, 'mapId');
        state.currentMapId = mapId;
        state.selfPlayer.stopAt(read.vec(p.pos));
        state.emit('map_change_requested', mapId);
    });
}
