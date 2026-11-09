/// <summary>
/// Persistent controller for one NPC (monster): pure data plus its live AI slot (<see cref="Behavior"/>).
/// Lives purely in memory — never persisted. One instance per NPC id for the process lifetime; reset
/// in place on respawn (by <see cref="NpcController"/>) rather than recreated, so anything
/// holding a reference (e.g. an in-flight <see cref="SkillsController"/> cast) keeps working across
/// death/respawn. Also implements <see cref="IGatherable"/> so a player can auto-approach it the same
/// way they auto-approach a resource node — <see cref="MerchantController.OpenShop"/>/
/// <see cref="QuestController.OpenDialogue"/> both route through
/// <see cref="InteractMovementController"/> now, walking the player into range first if needed instead of
/// silently no-oping on a too-far click.
/// </summary>
public class NpcActor : ActorBase, IGatherable
{
    /// <summary>Where this NPC is in its life: see <see cref="NpcLife"/>. Driven only by <see cref="NpcController"/>.</summary>
    public NpcLife Life { get; set; } = NpcLife.Alive;

    /// <summary>A respawn came due while the body still lay there (<see cref="NpcLife.Dead"/>): <see cref="NpcController.RemoveCorpse"/> runs it right after the despawn.</summary>
    public bool RespawnWhenCorpseGone { get; set; }

    public NpcTemplate Template { get; init; }
    public Position SpawnPos { get; init; }

    /// <summary>This NPC's level — see <see cref="NpcTemplate.Level"/>.</summary>
    public int Level => Template.Level;

    /// <summary>Where a <see cref="NpcKind.Civilian"/> NPC lives/works — set by <see cref="NpcController.SpawnCivilian"/>, null for monsters.</summary>
    public Position HomePos { get; init; }

    /// <summary>The work zone's representative point (its centroid) — used only to pick a direction/target for <see cref="CivilianRoutineBehavior.GoToWork"/> to path toward; the NPC stops at <see cref="WorkZone"/>'s edge rather than walking all the way here.</summary>
    public Position WorkPos { get; init; }

    /// <summary>The authored zone the NPC works in (e.g. "Northern Forest"), null if the map has no such zone (or wasn't loaded) — see <see cref="MovementController.MoveToZoneEdge"/>.</summary>
    public MapZone WorkZone { get; init; }

    /// <summary>Where the NPC actually stopped upon reaching work — the zone's edge, not its centroid — and the anchor <see cref="HuntJobBehavior"/>/<see cref="WoodcutJobBehavior"/> scan/patrol around. Defaults to <see cref="WorkPos"/> until the first arrival.</summary>
    public Position WorkAnchor { get; set; }

    public NpcBehaviorStack Behavior { get; } = new();
    public NpcBehaviorContext BehaviorCtx { get; set; }

    /// <summary>This NPC's current aggro target, if any — see <see cref="AggroState"/>.</summary>
    public AggroState Aggro { get; } = new();

    /// <summary>
    /// Which <see cref="PoiSpawnerController"/> camp (if any) owns this monster — null for every
    /// ordinary <see cref="NpcController.SpawnFlavorNpcs"/>
    /// spawn. Set by <see cref="PoiSpawnerController"/> right after <see cref="NpcController.Spawn"/>
    /// returns (mutable, not constructor-init, since it's assigned after creation rather than at
    /// <see cref="NpcController.CreateNpc"/> time). <see cref="NpcController.HandleDeath"/> checks this
    /// to skip its own per-template respawn scheduling for a tagged NPC — the owning POI's wave/pack/
    /// guarded-boss policy decides if and when it comes back instead.
    /// </summary>
    public int? SpawnerId { get; set; }

    /// <summary>
    /// The zone a <see cref="PoiSpawnerController"/> spawned this monster in, or null (ordinary flavour spawns, civilians). Idle wandering
    /// (<see cref="WanderBehavior"/>) never picks a destination outside it, so a monster does not drift out of its own area; chasing a
    /// player is not restricted by it.
    /// </summary>
    public MapZone SpawnZone { get; init; }

    /// <summary>
    /// This NPC's item stock — templateId to count, dual-purpose depending on role. For a
    /// <see cref="NpcKind.Merchant"/> a key's mere presence means that item is for sale, unlimited (see
    /// <see cref="MerchantController.TryBuy"/>) — the count itself is meaningless there, just a leftover
    /// of how <see cref="NpcController.SeedMerchantStock"/> seeds the dictionary. For a worker that buys
    /// from another worker (e.g. a Blacksmith buying ore/coal from a Miner via
    /// <see cref="MerchantController.SellFromWorker"/>) the count is real: raw materials on hand, consumed
    /// by its own job behavior rather than sold to players.
    /// </summary>
    public Dictionary<int, int> ItemStock { get; } = new();

    // IGatherable — see the class doc comment. Same single InteractRange value Merchant/Quest
    // already each hardcoded independently; DurationMs 0 since opening a shop/dialogue has
    // no channel, just an approach.
    public double InteractRange => 80.0;
    public long DurationMs => 0;
    public bool CanInteract => !Destroyed && !this.IsDead();
}

/// <summary>
/// The server-side life cycle of an <see cref="NpcActor"/>. <see cref="Alive"/> -> <see cref="Dead"/> (hp 0; the body stays in the world and in the
/// spatial grid for <see cref="CorpseConfig.CorpseMs"/>: clients see it lying there, it is not a valid target and acts on nothing, but effects already
/// in flight, such as a knockback, still move it) -> <see cref="Despawned"/> (out of the grid, <see cref="ActorDespawned"/> sent, waiting for its
/// respawn). <see cref="EntityExtensions.IsDead"/> (hp 0) is true in both of the last two.
/// </summary>
public enum NpcLife { Alive, Dead, Despawned }
