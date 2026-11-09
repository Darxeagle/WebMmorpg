using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Threading;

/// <summary>
/// Sole owner of live entity storage: every <see cref="PlayerActor"/>/<see cref="NpcActor"/> currently
/// in the world lives in this registry's dictionaries and nowhere else. Also owns NPC id allocation and
/// placement (adding/removing entities from the <see cref="SpatialGridController"/> alongside storage)
/// — <see cref="PlayerController"/>/<see cref="NpcController"/> call in here rather than keeping their
/// own dictionaries, and resolve the persistent <see cref="IActor"/> for any id via <see cref="GetActor"/>,
/// routed by the player/NPC id-sign convention (<see cref="ActorIds.IsNpc"/>). Building the actual
/// <see cref="NpcActor"/> from a template is <see cref="NpcController.CreateNpc"/>'s job, not this
/// class's — it only stores what it's handed.
/// </summary>
public class EntityRegistry
{
    private readonly SpatialGridController _grid;
    private readonly ConcurrentDictionary<int, PlayerActor> _players = new();
    private readonly ConcurrentDictionary<int, NpcActor> _npcs = new();
    private readonly ConcurrentDictionary<int, ItemEntity> _groundItems = new();
    private readonly ConcurrentDictionary<int, ResourceNodeEntity> _resourceNodes = new();
    private readonly ConcurrentDictionary<int, InteractableEntity> _interactables = new();
    private readonly ConcurrentDictionary<int, IActor> _actors = new();
    private readonly ConcurrentDictionary<int, IEntity> _entities = new();
    private int _nextGeneratedId = 0;

    public EntityRegistry(SpatialGridController grid)
    {
        _grid = grid;
    }

    public ICollection<NpcActor> Npcs => _npcs.Values;
    public ICollection<PlayerActor> Players => _players.Values;
    public ICollection<ItemEntity> GroundItems => _groundItems.Values;
    public ICollection<ResourceNodeEntity> ResourceNodes => _resourceNodes.Values;
    public ICollection<InteractableEntity> Interactables => _interactables.Values;
    public ICollection<IActor> Actors => _actors.Values;
    public ICollection<IEntity> Entities => _entities.Values;

    /// <summary>Returns null if there is no live actor for the given id (e.g. a player who isn't currently connected/active); callers must null-check.</summary>
    public IActor? GetActor(int id) => _actors.TryGetValue(id, out var actor) ? actor : null;
    public PlayerActor? GetPlayer(int id) => _players.TryGetValue(id, out var player) ? player : null;
    public NpcActor? GetNpc(int id) => _npcs.TryGetValue(id, out var npc) ? npc : null;
    public ItemEntity? GetGroundItem(int id) => _groundItems.TryGetValue(id, out var item) ? item : null;
    public ResourceNodeEntity? GetResourceNode(int id) => _resourceNodes.TryGetValue(id, out var node) ? node : null;
    public InteractableEntity? GetInteractable(int id) => _interactables.TryGetValue(id, out var interactable) ? interactable : null;

    /// <summary>Stores an already-built actor as the active one for its id (always the character's own id — assigned by the caller, never auto-generated) and places it in the spatial grid. Call once when a character becomes active on a connection.</summary>
    public void AddPlayer(PlayerActor player)
    {
        _players[player.Id] = player;
        _actors[player.Id] = player;
        _entities[player.Id] = player;
        _grid.Update(player, player.Position);
    }

    /// <summary>Stores an already-built NPC actor and places it in the spatial grid. Call once per freshly-constructed NPC. Ordinary (non-DB-identity) NPCs are left at the default <c>Id == 0</c> and get a negative id auto-allocated here, so generated ids never collide with assigned positive ones (player characterIds, and any future DB-identity NPC that arrives with its own id already set).</summary>
    public void AddNpc(NpcActor npc)
    {
        if (npc.Id == 0) npc.Id = Interlocked.Decrement(ref _nextGeneratedId);
        _npcs[npc.Id] = npc;
        _actors[npc.Id] = npc;
        _entities[npc.Id] = npc;
        _grid.Update(npc, npc.Position);
    }
    

    /// <summary>Removes a player's actor from storage and the grid. Returns the removed actor (for the caller to interrupt/persist), or null if it had none.</summary>
    public PlayerActor? RemovePlayer(int characterId)
    {
        if (!_players.TryRemove(characterId, out var actor)) return null;
        _actors.TryRemove(characterId, out _);
        _entities.TryRemove(characterId, out _);
        _grid.Remove(actor);
        return actor;
    }

    /// <summary>Stores a freshly-dropped ground item and places it in the spatial grid — same id-allocation/placement pattern as <see cref="AddNpc"/> (shares the same generated-id counter, so the two never collide). Not added to <see cref="Actors"/>: <see cref="ItemEntity"/> isn't an <see cref="IActor"/>, it never moves or fights.</summary>
    public void AddGroundItem(ItemEntity itemEntity)
    {
        if (itemEntity.Id == 0) itemEntity.Id = Interlocked.Decrement(ref _nextGeneratedId);
        _groundItems[itemEntity.Id] = itemEntity;
        _entities[itemEntity.Id] = itemEntity;
        _grid.Update(itemEntity, itemEntity.Position);
    }

    /// <summary>Removes a ground item from storage and the grid (pickup or despawn timeout). Returns the removed item, or null if it was already gone.</summary>
    public ItemEntity? RemoveGroundItem(int id)
    {
        if (!_groundItems.TryRemove(id, out var item)) return null;
        _entities.TryRemove(id, out _);
        _grid.Remove(item);
        return item;
    }

    /// <summary>Stores a freshly-placed resource node (e.g. a tree) and places it in the spatial grid — same id-allocation/placement pattern as <see cref="AddNpc"/>/<see cref="AddGroundItem"/> (shares the same generated-id counter, so none of the three ever collide). Not added to <see cref="Actors"/>: <see cref="ResourceNodeEntity"/> isn't an <see cref="IActor"/>, it never moves or fights. A gathered node is removed once its respawn timer elapses (see <see cref="RemoveResourceNode"/>) and replaced by a fresh instance elsewhere in its zone — see <see cref="ResourceNodeController.Gather"/> — rather than reset in place the way an NPC respawns.</summary>
    public void AddResourceNode(ResourceNodeEntity node)
    {
        if (node.Id == 0) node.Id = Interlocked.Decrement(ref _nextGeneratedId);
        _resourceNodes[node.Id] = node;
        _entities[node.Id] = node;
        _grid.Update(node, node.Position);
    }

    /// <summary>Removes a depleted resource node from storage and the grid once its respawn timer elapses — same removal shape as <see cref="RemoveGroundItem"/>. Returns the removed node, or null if it was already gone.</summary>
    public ResourceNodeEntity? RemoveResourceNode(int id)
    {
        if (!_resourceNodes.TryRemove(id, out var node)) return null;
        _entities.TryRemove(id, out _);
        _grid.Remove(node);
        return node;
    }

    /// <summary>Stores a freshly-placed interactable (lore fixture or lever/valve) and places it in the spatial grid — same id-allocation/placement/permanence pattern as <see cref="AddResourceNode"/>, just with <see cref="InteractableEntity.Interacted"/>/<see cref="InteractableEntity.Enabled"/> toggling instead of availability.</summary>
    public void AddInteractable(InteractableEntity interactable)
    {
        if (interactable.Id == 0) interactable.Id = Interlocked.Decrement(ref _nextGeneratedId);
        _interactables[interactable.Id] = interactable;
        _entities[interactable.Id] = interactable;
        _grid.Update(interactable, interactable.Position);
    }
}
