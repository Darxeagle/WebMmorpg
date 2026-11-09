using System;
using System.Collections.Generic;
using Microsoft.Extensions.Logging;

/// <summary>Tunable corpse numbers, injected the same way <see cref="LootConfig"/> is.</summary>
public class CorpseConfig
{
    /// <summary>How long a dead NPC's body lies in the world (visible, in the spatial grid) before it is despawned. A respawn that comes due earlier waits for it.</summary>
    public long CorpseMs { get; init; } = 10000;
}

/// <summary>
/// Gameplay-owned policy for all NPC instances — monsters and civilians alike — spawns them via
/// <see cref="EntityRegistry"/> and runs the death/respawn policy entirely on its own schedule
/// (<see cref="TickScheduler"/>). Fully synchronous and autonomous: no network or DB access, no async
/// methods — the world keeps simulating on its own. Storage/placement of the actors themselves lives on
/// <see cref="EntityRegistry"/>; this class only decides when to create/despawn/respawn one. Wiring up an
/// NPC's actual AI (behavior context, initial behavior) is <see cref="NpcBehaviorController"/>'s job, not
/// this class's — kept separate so spawn/despawn/respawn policy and AI-assignment policy can change
/// independently. NPCs share the same spatial grid as players but use negative ids
/// (<see cref="ActorIds.IsNpc"/>) so the two id spaces never collide.
/// </summary>
public class NpcController
{
    private readonly SpatialGridController _grid;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly EntityRegistry _entities;
    private readonly LootController _loot;
    private readonly NpcBehaviorController _behaviors;
    private readonly GameEventBus _events;
    private readonly ILogger<NpcController> _logger;
    private readonly LevelController _levels;
    private readonly EffectsController _effects;
    private readonly MovementController _movement;
    private readonly CorpseConfig _corpseConfig;

    // Every TemplateId a placement routine has already placed — SpawnFlavorNpcs consults this so a
    // template only ever goes through it once, whichever routine ran first.
    private readonly HashSet<int> _spawnedTemplateIds = new();

    public NpcController(SpatialGridController grid, TickScheduler scheduler, TickClock clock, EntityRegistry entities,
        LootController loot, NpcBehaviorController behaviors, GameEventBus events, ILogger<NpcController> logger, LevelController levels, EffectsController effects,
        MovementController movement, CorpseConfig corpseConfig)
    {
        _effects = effects;
        _movement = movement;
        _corpseConfig = corpseConfig;
        _grid = grid;
        _scheduler = scheduler;
        _clock = clock;
        _entities = entities;
        _loot = loot;
        _behaviors = behaviors;
        _events = events;
        _logger = logger;
        _levels = levels;

        events.Subscribe<ActorDamaged>(OnActorDamaged);
    }

    /// <summary>Reacts to a lethal hit on one of our own NPCs — <see cref="CombatController.ApplyDamage"/> raises this for every hit regardless of who owns the target, same as <see cref="PlayerController"/> reacting to it for player death.</summary>
    private void OnActorDamaged(ActorDamaged e)
    {
        if (e.TargetDied && e.Target is NpcActor n)
            HandleDeath(n, e.Attacker);
    }

    // Last-resort spot for an NPC template whose map has neither a SpawnPoint, a "<Name> Home" point nor a "Spawn" point.
    private static readonly Position FallbackSpawnPos = new(450, 330, 0);

    /// <summary>Respawn delay for every NPC <see cref="HandleDeath"/> owns directly (Civilian/Merchant/Guard) — <see cref="NpcTemplate"/> carries no respawn timing of its own; a spawner-owned NPC (<see cref="NpcActor.SpawnerId"/> set) uses its own <c>PoiSpawnerParams.RespawnMs</c>/<c>ReinforcementDelayMs</c>/<c>PackRespawnMs</c> instead, since the same template can be scattered at a different pace in a different location.</summary>
    private const long DefaultRespawnMs = 20000;

    /// <summary>
    /// Generic mechanism for every <see cref="NpcKind.Civilian"/>/<see cref="NpcKind.Merchant"/> template
    /// (plus the "neutral prop" Monster exception <see cref="IsFlavorSpawnCandidate"/> carves out) that no
    /// other routine has already placed (tracked via <see cref="_spawnedTemplateIds"/>) — the sole mechanism
    /// a location's quest-giver/shopkeeper/job-civilian roster goes through, entirely data-driven: authoring
    /// a template in the "Npcs" sheet tab needs no <see cref="NpcController"/> code change, ever. Placement,
    /// in priority order:
    /// <list type="number">
    /// <item><see cref="NpcParams.SpawnPoint"/>, if authored — resolved via <see cref="MapData.GetPointByName"/>
    /// and thrown loudly (<see cref="InvalidOperationException"/>) if it doesn't resolve, since an explicitly
    /// authored reference that doesn't exist is a real data mistake, not a "maybe not ready yet" situation.</item>
    /// <item>Otherwise, the older <c>"&lt;Name&gt; Home"</c>-then-<c>"Spawn"</c>-then-<see cref="FallbackSpawnPos"/>
    /// convention, unchanged, for every template authored before <see cref="NpcParams.SpawnPoint"/> existed.</item>
    /// </list>
    /// If the template also authors <see cref="JobParams.WorkZone"/> (only meaningful together with a real
    /// <see cref="NpcParams.Job"/>), it's spawned via <see cref="SpawnCivilian"/> with that zone's centroid as
    /// its work point instead of a plain stationary <see cref="Spawn"/> — same throw-if-missing treatment as
    /// <see cref="NpcParams.SpawnPoint"/>. A <see cref="NpcKind.Merchant"/> also gets its stock seeded
    /// (<see cref="SeedMerchantStock"/>) so it's a fully functional shop, not an empty shell. Finishes by
    /// calling <see cref="SpawnGateGuards"/> — Guard-kind templates use a different, many-points-per-template
    /// placement shape this method's own one-template-one-point loop can't express, see that method's own doc
    /// comment. Call once at startup.
    /// </summary>
    public void SpawnFlavorNpcs()
    {
        foreach (var template in GameData.GetNpcs())
        {
            if (_spawnedTemplateIds.Contains(template.TemplateId)) continue;
            if (!IsFlavorSpawnCandidate(template)) continue;

            var pos = ResolveSpawnPosition(template);

            NpcActor npc;
            if (template.Params.Kind == NpcKind.Civilian && template.Params.Job != null)
            {
                // Any job-having Civilian needs SpawnCivilian (HomePos/WorkPos both set) for
                // NpcBehaviorController.AssignInitialBehavior to grant it CivilianRoutineBehavior at all —
                // with a WorkZone authored, it wanders there; without one, it works in place (home == work,
                // e.g. a Blacksmith crafting at its own spot), same as this game's original bespoke roster.
                npc = ResolveWorkZone(template) is { } workZone
                    ? SpawnCivilian(template, pos, workZone.Centroid, workZone.Zone, template.LocationMapId)
                    : SpawnCivilian(template, pos, pos, mapId: template.LocationMapId);
            }
            else
            {
                npc = Spawn(template, pos);
            }

            if (template.Params.Kind == NpcKind.Merchant)
                SeedMerchantStock(npc);
        }

        SpawnGateGuards();
    }

    /// <summary>See <see cref="SpawnFlavorNpcs"/>'s own doc comment for the priority order — <see cref="NpcParams.SpawnPoint"/> first (throws if authored but unresolvable), else the older name-derived cascade. Public so tests can exercise the resolution/throw behavior directly with synthetic templates, same rationale <see cref="Spawn"/>'s own doc comment gives.</summary>
    public static Position ResolveSpawnPosition(NpcTemplate template)
    {
        if (!string.IsNullOrWhiteSpace(template.Params.SpawnPoint))
        {
            var point = MapData.GetPointByName(template.LocationMapId, template.Params.SpawnPoint);
            if (point == null)
                throw new InvalidOperationException(
                    $"NpcTemplate {template.TemplateId} ('{template.Name}') authors SpawnPoint '{template.Params.SpawnPoint}' " +
                    $"but map '{template.LocationMapId}' has no point with that exact name.");
            return point.Position;
        }

        return MapData.GetPointByName(template.LocationMapId, $"{template.Name} Home")?.Position
            ?? MapData.GetPointByName(template.LocationMapId, "Spawn")?.Position
            ?? FallbackSpawnPos;
    }

    public readonly record struct ResolvedWorkZone(Position Centroid, MapZone Zone);

    /// <summary>Resolves <see cref="JobParams.WorkZone"/> (null if the template has no <see cref="NpcParams.Job"/> or no zone authored on it) — throws if a zone name IS authored but doesn't exist on the template's own map, same "authored but broken" treatment as <see cref="NpcParams.SpawnPoint"/>. Public, same testability rationale as <see cref="ResolveSpawnPosition"/>.</summary>
    public static ResolvedWorkZone? ResolveWorkZone(NpcTemplate template)
    {
        var zoneName = template.Params.Job?.WorkZone;
        if (string.IsNullOrWhiteSpace(zoneName)) return null;

        var zone = MapData.GetZoneByName(template.LocationMapId, zoneName);
        if (zone == null)
            throw new InvalidOperationException(
                $"NpcTemplate {template.TemplateId} ('{template.Name}') authors Job.WorkZone '{zoneName}' " +
                $"but map '{template.LocationMapId}' has no zone with that exact name.");

        return new ResolvedWorkZone(MapData.GetZoneCentroid(template.LocationMapId, zoneName)!, zone);
    }

    /// <summary>
    /// Spawns one <see cref="NpcActor"/> per <c>"GateGuard"</c>-kind point on a <see cref="NpcKind.Guard"/>
    /// template's own map — the many-points-per-template counterpart to <see cref="SpawnFlavorNpcs"/>'s own
    /// one-point-per-template loop, needed because a real gate roster is inherently N posts sharing one
    /// template, not one post per template the way every other flavor-spawn candidate works. Each spawned
    /// instance holds its own post via <see cref="GuardBehavior"/>, which reads only <see cref="NpcActor.SpawnPos"/>
    /// — fully generic, no per-post identity needed beyond where it's standing. Zero <c>"GateGuard"</c> points
    /// on a map is a valid "no guards here yet" state, not an error; called once, from <see cref="SpawnFlavorNpcs"/>.
    /// Public, and takes an optional <paramref name="mapIdOverride"/>, same testability rationale as every
    /// other spawn method here — lets a test target a synthetic map without needing a real Guard-kind
    /// template's own <see cref="NpcTemplate.LocationMapId"/> to match it.
    /// </summary>
    public void SpawnGateGuards(string mapIdOverride = null)
    {
        foreach (var template in GameData.GetNpcs())
        {
            if (template.Params.Kind != NpcKind.Guard) continue;
            if (_spawnedTemplateIds.Contains(template.TemplateId)) continue;

            var mapId = mapIdOverride ?? template.LocationMapId;
            foreach (var point in MapData.GetPointsByKind(mapId, "GateGuard"))
                Spawn(template, point.Position, mapId);
        }
    }

    /// <summary>
    /// A quest-giver/shopkeeper Civilian or Merchant, same as always — plus a stationary Monster-kind
    /// "neutral" prop (<see cref="NpcTemplate.EffectiveStats"/>' <see cref="Stats.MovementSpeed"/> exactly 0,
    /// e.g. an aura-granting flower: neutral so it can be killed like any other Monster-kind NPC, per
    /// <see cref="CombatService.IsAttackable"/>, but placed at its own point the same passive way a Civilian
    /// is, not through a <see cref="PoiSpawnerController"/> camp). Zero speed is a safe, exclusive signal here
    /// — no real fighting Monster template authors it (it couldn't chase, flee, or approach at all), so this
    /// can't accidentally sweep up a real camp's monster the way a bare <c>Kind == Monster</c> check would. A <see cref="NpcParams.Harmless"/> monster is never a prop:
    /// it stands still because it has no behavior, so its speed (0 included) says nothing about where it is placed - its spawner does.
    /// Guard-kind is deliberately excluded — see <see cref="SpawnGateGuards"/>'s own doc comment for why it
    /// needs a different placement shape entirely.
    /// </summary>
    public static bool IsFlavorSpawnCandidate(NpcTemplate template) =>
        template.Params.Kind == NpcKind.Civilian || template.Params.Kind == NpcKind.Merchant ||
        (template.Params.Kind == NpcKind.Monster && template.EffectiveStats.MovementSpeed == 0 && !template.Params.Harmless);

    /// <summary>
    /// Seeds a freshly-spawned Merchant's <see cref="NpcActor.ItemStock"/> from every item's config-authored
    /// <see cref="ItemTemplate.MerchantStock"/> (the baseline assortment every merchant in the game carries)
    /// plus its own template's <see cref="NpcTemplate.MerchantStock"/> entries, if any — the mechanism a
    /// location's own vendor carries gear no other merchant does (e.g. a dungeon's exclusive weapon) without
    /// making it purchasable everywhere. Unlimited once seeded — see <see cref="MerchantController.TryBuy"/>
    /// — on top of whatever it later accrues from workers delivering loot or players selling to it.
    /// </summary>
    private static void SeedMerchantStock(NpcActor merchantNpc)
    {
        foreach (var item in GameData.GetItems())
            if (item.MerchantStock > 0)
                merchantNpc.ItemStock[item.TemplateId] = item.MerchantStock;

        if (merchantNpc.Template.MerchantStock != null)
            foreach (var entry in merchantNpc.Template.MerchantStock)
                merchantNpc.ItemStock[entry.ItemTemplateId] = entry.Stock;
    }

    /// <summary>Spawns one NPC from a template at a given point, on <paramref name="mapId"/> (defaulting to the template's own <see cref="NpcTemplate.LocationMapId"/> — pass an explicit one when a spawner is placing a reused template on a different map than its own default, e.g. <see cref="PoiSpawnerController"/>). Public so tests — and any future dynamic spawn source — can create an NPC directly.</summary>
    public NpcActor Spawn(NpcTemplate template, Position pos, string mapId = null, MapZone spawnZone = null)
    {
        var npc = CreateNpc(template, pos, mapId: mapId, spawnZone: spawnZone);
        _behaviors.Bind(npc);
        return npc;
    }

    /// <summary>Spawns a <see cref="NpcKind.Civilian"/> NPC that lives at <paramref name="home"/> and works at <paramref name="work"/> (stopping at <paramref name="workZone"/>'s edge rather than walking all the way to <paramref name="work"/>, if given) — see <see cref="CivilianRoutineBehavior"/> for the resulting home/work/rest loop. <paramref name="mapId"/> defaults to the template's own <see cref="NpcTemplate.LocationMapId"/>, same override rationale as <see cref="Spawn"/>'s.</summary>
    public NpcActor SpawnCivilian(NpcTemplate template, Position home, Position work, MapZone workZone = null, string mapId = null)
    {
        var npc = CreateNpc(template, home, home, work, workZone, mapId);
        _behaviors.Bind(npc);
        return npc;
    }

    /// <summary>Builds a fresh <see cref="NpcActor"/> from its template at the given spawn point and hands it to <see cref="EntityRegistry"/> for storage/placement. <see cref="NpcActor.BehaviorCtx"/> is left for the caller to set (via <see cref="NpcBehaviorController.Bind"/>), since it needs dependencies only that controller has.</summary>
    private NpcActor CreateNpc(NpcTemplate template, Position pos, Position home = null, Position work = null, MapZone workZone = null, string mapId = null, MapZone spawnZone = null)
    {
        _spawnedTemplateIds.Add(template.TemplateId);
        var maxHp = (int)MathF.Round(template.EffectiveStats.Health);
        var health = new HealthState { Hp = maxHp, MaxHp = maxHp };
        var npc = new NpcActor
        {
            Type = EntityType.npc,
            MapId = mapId ?? template.LocationMapId,
            Template = template,
            SpawnPos = pos,
            HomePos = home,
            WorkPos = work,
            WorkZone = workZone,
            WorkAnchor = work,
            SpawnZone = spawnZone,
            MovementSpeed = template.EffectiveStats.MovementSpeed,
            Health = health,
            Battle = new RpgUnitModel(new Stats { Health = maxHp }, health),
            Movement = new MovementState { Pos = pos }
        };
        _entities.AddNpc(npc);
        return npc;
    }

    /// <summary>
    /// Death policy: the NPC becomes <see cref="NpcLife.Dead"/> — its behavior is stopped, its buffs cleared, any walk
    /// halted, but the body STAYS in the world and the spatial grid (clients keep seeing it, hp 0) for
    /// <see cref="CorpseConfig.CorpseMs"/>, then <see cref="RemoveCorpse"/> despawns it. A displacement already in flight
    /// (a knockback) is not cancelled: effects keep applying to the body exactly as before. Schedules a timed respawn —
    /// unless <see cref="NpcActor.SpawnerId"/> is set, in which case a <see cref="PoiSpawnerController"/>
    /// camp owns this NPC's respawn policy instead (wave reinforcement, whole-pack wipe, or a
    /// guarded-boss's guards) and reacts to the <see cref="ActorDied"/> published just below on its
    /// own; scheduling a default respawn here too would double-spawn it. Either way a respawn counts from the death
    /// and is held back until the corpse is gone (<see cref="Respawn"/>). Idempotent: a second lethal effect of the
    /// same hit finds the NPC already dead and does nothing (no second loot roll, kill credit or respawn timer). <paramref name="killer"/> (from
    /// <see cref="ActorDamaged.Attacker"/>, the killing blow) is who <see cref="LootController.SpawnDrop"/>
    /// credits the loot to directly — null only if the attacker is already gone (e.g. disconnected between
    /// the hit landing and this running), in which case it falls back to an ordinary ground drop.
    /// </summary>
    private void HandleDeath(NpcActor n, IActor? killer)
    {
        if (n.Life != NpcLife.Alive) return;
        var npcId = n.Id;
        n.Life = NpcLife.Dead;

        n.Behavior.Stop();
        _effects.ClearAllBuffs(n); // a Root/Fear/DoT must not survive into the next life (and a dead NPC must not keep ticking); done while viewers still know the NPC, so they get the BuffExpired
        _movement.HaltWalkOnDeath(n); // a body does not keep walking or fleeing; a knockback in flight is left alone
        var deathPos = n.Position;
        _events.Publish(new ActorDied(n, deathPos));
        _loot.SpawnDrop(n.Template, deathPos, n.MapId, killer);
        if (killer is PlayerActor player)
        {
            player.Kills++; // before the XP: the PlayerExpChanged it ends in is what saves the count and re-checks the auto quests
            _levels.GrantKillExp(player, n.Template);
        }

        // Any NPC still attacking this now-dead target drops the fight and resumes whatever it was doing
        // before (wandering, a civilian's job) — see NpcBehaviorController.ForgetTarget's own doc comment
        // for why this has to be a direct call, in this exact order (after the loot above is credited),
        // rather than another ActorDamaged subscriber.
        _behaviors.ForgetTarget(n);

        _scheduler.Schedule(_clock.CurrentTick + TickMath.ToTicks(_corpseConfig.CorpseMs, _clock.TickLengthMs), () => RemoveCorpse(npcId));

        if (n.SpawnerId == null)
        {
            var respawnTick = _clock.CurrentTick + TickMath.ToTicks(DefaultRespawnMs, _clock.TickLengthMs);
            _scheduler.Schedule(respawnTick, () => Respawn(npcId));
        }
    }

    /// <summary>
    /// The corpse's time is up: whatever displacement is still running ends where the body is, its buffs are cleared (a knockback
    /// stun applied to the body after death must not reach the next life), it leaves the spatial grid and <see cref="ActorDespawned"/>
    /// goes out, which is what makes clients drop it. A respawn that came due while the body lay there (<see cref="Respawn"/>) runs now.
    /// No-op unless the NPC is still <see cref="NpcLife.Dead"/> (it may have been respawned already).
    /// </summary>
    public void RemoveCorpse(int npcId)
    {
        var n = _entities.GetNpc(npcId);
        if (n == null || n.Life != NpcLife.Dead) return;

        var lastPos = _movement.InterruptMovement(n);
        _effects.ClearAllBuffs(n);
        n.Life = NpcLife.Despawned;
        _grid.Remove(n);
        _events.Publish(new ActorDespawned(n, lastPos));

        if (n.RespawnWhenCorpseGone)
        {
            n.RespawnWhenCorpseGone = false;
            Respawn(npcId);
        }
    }

    /// <summary>Resets an NPC to full health at its spawn point in place and re-triggers its initial AI. Normally reached only via <see cref="HandleDeath"/>'s own scheduled callback, but public so <see cref="PoiSpawnerController"/> can also call it directly for spawner-owned NPCs (a pack's synchronized wipe-respawn, or a guarded boss's guards repopulating once the boss itself returns) — see <see cref="NpcActor.SpawnerId"/>.</summary>
    public void Respawn(int npcId)
    {
        var n = _entities.GetNpc(npcId);
        if (n == null) return;

        // Its corpse still lies there: no second body appears next to it. The respawn is remembered and runs the moment the corpse despawns.
        if (n.Life == NpcLife.Dead)
        {
            n.RespawnWhenCorpseGone = true;
            return;
        }

        var lastPos = n.Position; // still its death position — HandleDeath never overwrites this, only Respawn does, below
        n.Life = NpcLife.Alive;
        n.Health.Hp = n.Health.MaxHp;
        n.Movement.IsMoving = false;
        n.Position = n.SpawnPos; // civilians' SpawnPos == HomePos (set at SpawnCivilian time)

        _grid.Update(n, n.SpawnPos);

        _behaviors.AssignInitialBehavior(n);

        _events.Publish(new ActorRespawned(n));
        _events.Publish(new ActorTeleported(n, n.MapId, lastPos, n.SpawnPos));
    }
}
