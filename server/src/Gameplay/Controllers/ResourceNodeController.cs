using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Extensions.Logging;

/// <summary>
/// Gameplay-owned policy for gatherable world objects (trees, etc.): placement, availability, and the
/// gather/respawn cycle — the same role <see cref="NpcController"/> plays for monster spawn/death/respawn,
/// scaled down for objects with no health or AI of their own. Storage/placement of the entities
/// themselves lives on <see cref="EntityRegistry"/> (this class only decides when to place/gather one),
/// same split <see cref="NpcController"/> has with it. <see cref="Gather"/> only rolls and returns the
/// yield — it doesn't drop anything itself, since a gathering NPC carries its haul home first (see
/// <see cref="WoodcutJobBehavior"/>); <see cref="DeliverYield"/> is the one place that actually calls
/// <see cref="LootController.SpawnItem"/>, reusing its existing ground-item spawn/despawn lifecycle
/// rather than inventing an NPC inventory system.
/// </summary>
public class ResourceNodeController
{
    private readonly EntityRegistry _entities;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly LootController _loot;
    private readonly GameEventBus _events;
    private readonly ILogger<ResourceNodeController> _logger;
    private readonly Random _rng = new();

    // No fixed routine places any ResourceNodeTemplate anymore (see SpawnFlavorNodes) — this only guards
    // against a template ever being placed twice, same tracking NpcController.SpawnFlavorNpcs keeps via
    // its own _spawnedTemplateIds, in case a future spawn path needs to claim a template ahead of it.
    private readonly HashSet<int> _spawnedTemplateIds = new();

    public ResourceNodeController(EntityRegistry entities, TickScheduler scheduler, TickClock clock, LootController loot, GameEventBus events, ILogger<ResourceNodeController> logger)
    {
        _entities = entities;
        _scheduler = scheduler;
        _clock = clock;
        _loot = loot;
        _events = events;
        _logger = logger;
    }

    public ICollection<ResourceNodeEntity> Nodes => _entities.ResourceNodes;

    /// <summary>
    /// The sole placement mechanism for every <see cref="ResourceNodeTemplate"/> (Tree, Iron Vein, Coal Vein,
    /// and every location-authored gatherable like Gallowmoor Den's own Silver Vein alike — no more fixed
    /// hardcoded demo routines exist) — entirely data-driven: authoring a template in the "ResourceNodes"
    /// sheet tab needs no <see cref="ResourceNodeController"/> code change, mirroring
    /// <see cref="NpcController.SpawnFlavorNpcs"/> for civilians/merchants and
    /// <see cref="PoiSpawnerController.SpawnScatter"/> for ambient monsters. Only templates with both a real
    /// <see cref="ResourceNodeTemplate.ZoneName"/> and a positive <see cref="ResourceNodeTemplate.Population"/>
    /// authored are scattered — <see cref="_spawnedTemplateIds"/> only matters for guarding against a future
    /// fixed routine placing the same template twice, nothing currently populates it before this runs. Call
    /// once at startup. <paramref name="mapIdOverride"/> is test-only: production always spawns each template
    /// on its own authored <see cref="ResourceNodeTemplate.LocationMapId"/>.
    /// </summary>
    public void SpawnFlavorNodes(string mapIdOverride = null)
    {
        foreach (var template in GameData.GetResourceNodes())
        {
            if (_spawnedTemplateIds.Contains(template.TemplateId)) continue;
            if (string.IsNullOrWhiteSpace(template.ZoneName) || template.Population <= 0) continue;

            ScatterNodes(mapIdOverride ?? template.LocationMapId, template.ZoneName, template, template.Population);
        }
    }

    /// <summary>
    /// Scatters <paramref name="population"/> independent copies of <paramref name="template"/> across
    /// <paramref name="zoneName"/> — the resource-node equivalent of
    /// <see cref="PoiSpawnerController.SpawnScatter"/>, public so <see cref="SpawnFlavorNodes"/>'s
    /// data-driven loop and tests can both reach it directly. No-ops (logs a warning) if the map or zone
    /// isn't loaded, same as every <see cref="PoiSpawnerController"/> spawn method's zone lookup.
    /// </summary>
    public void ScatterNodes(string mapId, string zoneName, ResourceNodeTemplate template, int population)
    {
        if (MapData.GetZoneByName(mapId, zoneName) == null)
        {
            _logger.LogWarning("ResourceNodeController: zone '{Zone}' not found, skipping scatter for '{Template}'", zoneName, template.Name);
            return;
        }

        for (var i = 0; i < population; i++)
        {
            var pos = MapData.RandomPointInZone(mapId, zoneName);
            if (pos == null) continue;
            Place(template, pos, mapId);
        }
    }

    /// <summary>Registers a new node at a fixed position and hands it to <see cref="EntityRegistry"/> for storage/placement. Call once per placement (e.g. from <see cref="SpawnFlavorNodes"/>). <paramref name="mapId"/> defaults to the template's own <see cref="ResourceNodeTemplate.LocationMapId"/>.</summary>
    public ResourceNodeEntity Place(ResourceNodeTemplate template, Position pos, string mapId = null)
    {
        var node = new ResourceNodeEntity { Template = template, Position = pos, MapId = mapId ?? template.LocationMapId };
        _entities.AddResourceNode(node);
        return node;
    }

    /// <summary>Closest available, non-destroyed node to <paramref name="near"/> within <paramref name="radius"/>, or null if none qualify.</summary>
    public ResourceNodeEntity FindNearestAvailable(Position near, double radius) =>
        _entities.ResourceNodes.Where(n => n.Available && !n.Destroyed && CombatController.InRange(near, n.Position, radius))
                 .OrderBy(n => CombatController.Distance(near, n.Position))
                 .FirstOrDefault();

    /// <summary>Depletes the node and schedules its despawn-then-relocate after its template's respawn time (see <see cref="Respawn"/>) — the same "dead for a while, then gone" shape <see cref="NpcController.HandleDeath"/>'s own scheduled respawn follows, except a node relocates to a fresh random point in its zone instead of resetting in place, since it carries no identity worth preserving across gathers. Returns the rolled yield (item template id and count) for the caller to carry — see <see cref="DeliverYield"/> for actually dropping it.</summary>
    public (int ItemTemplateId, int Count) Gather(ResourceNodeEntity node)
    {
        node.Available = false;
        _events.Publish(new ResourceNodeAvailabilityChanged(node));

        var template = node.Template;
        var count = template.YieldMinCount == template.YieldMaxCount
            ? template.YieldMinCount
            : _rng.Next(template.YieldMinCount, template.YieldMaxCount + 1);

        var respawnTick = _clock.CurrentTick + TickMath.ToTicks(template.RespawnMs, _clock.TickLengthMs);
        _scheduler.Schedule(respawnTick, () => Respawn(node));

        return (template.YieldItemTemplateId, count);
    }

    /// <summary>
    /// Removes the depleted <paramref name="node"/> from the world for good — <see cref="ActorDespawned"/>
    /// tells nearby clients it's gone, the same generic event/broadcast <see cref="NpcController.HandleDeath"/>
    /// publishes for a killed NPC's own grid removal — and places a fresh instance of its template at a new
    /// random point in <see cref="ResourceNodeTemplate.ZoneName"/> (the new instance's own placement, via
    /// <see cref="Place"/>, is what tells nearby clients it arrived — same "grid diff already covers spawn
    /// visibility" reasoning every other scatter routine in this class relies on). Falls back to the
    /// gathered node's own last position if the zone/map isn't loaded (e.g. a unit test with no
    /// <see cref="MapData.Load"/> call), same defensive fallback <see cref="SpawnFlavorNodes"/>'s own
    /// spawns use. Reached only via <see cref="Gather"/>'s own scheduled callback.
    /// </summary>
    private void Respawn(ResourceNodeEntity node)
    {
        var lastPos = node.Position;
        _entities.RemoveResourceNode(node.Id);
        _events.Publish(new ActorDespawned(node, lastPos));

        var pos = MapData.RandomPointInZone(node.MapId, node.Template.ZoneName) ?? lastPos;
        Place(node.Template, pos, node.MapId);
    }

    /// <summary>Drops a gatherer's accumulated haul as a ground item at <paramref name="pos"/> (its home) — a no-op for a non-positive count, so callers don't need to guard an empty/aborted shift themselves.</summary>
    public void DeliverYield(int itemTemplateId, int count, Position pos, string mapId)
    {
        if (count <= 0) return;
        _loot.SpawnItem(itemTemplateId, count, pos, mapId);
    }
}
