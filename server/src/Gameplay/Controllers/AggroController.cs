using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>
/// Shared aggro mechanics, used both by individual behaviors and by cross-NPC alert broadcasts:
/// <list type="bullet">
/// <item><see cref="FindNearbyTarget"/> — the "scan the spatial grid around an anchor for the first live
/// entity matching a predicate within some radius" loop, generalized out of the three near-identical copies
/// previously hand-rolled in <see cref="WanderBehavior.Scan"/>/<see cref="GuardBehavior.Scan"/>/
/// <see cref="HuntJobBehavior.Scan"/> (each also had its own private <c>Distance</c> helper —
/// <see cref="CombatController.Distance"/> already covers that).</item>
/// <item><see cref="AlertAllies"/> — "wake every idle (not already <see cref="AggroState.IsAggroed"/>) ally
/// within range onto an attacker", generalized out of <see cref="PoiSpawnerController"/>'s own pack-wake
/// loop (still the caller for spawner-pack alerts, now via this method) and reused by this class's own
/// <see cref="OnVillagerDamaged"/> subscription below.</item>
/// </list>
/// Registered as a DI singleton and force-resolved at startup (see <c>Program.cs</c>) purely so its
/// constructor's <see cref="ActorDamaged"/> subscription is live — same reason
/// <see cref="NpcBehaviorController"/>/<see cref="PoiSpawnerController"/> are force-resolved too.
/// </summary>
public class AggroController
{
    /// <summary>
    /// <see cref="OnVillagerDamaged"/>'s own alert radius — big enough to cover one settlement's own guard
    /// posts, but bounded so a fight in one corner of a map does not pull every gate guard of the whole map off
    /// its post. A magic-number distance rather than an
    /// exact zone-boundary check by design — see BUGS.md's "Village-wide guard alarm" entry for why a real
    /// per-city zone lookup would be the more precise alternative if this ever needs tightening further.
    /// </summary>
    private const double VillageAlarmRadius = 2000;

    private readonly EntityRegistry _entities;
    private readonly SpatialGridController _grid;

    public AggroController(EntityRegistry entities, SpatialGridController grid, GameEventBus events)
    {
        _entities = entities;
        _grid = grid;

        events.Subscribe<ActorDamaged>(OnVillagerDamaged);
    }

    /// <summary>Returns the first live entity within <paramref name="radius"/> of <paramref name="anchor"/> (spatial-grid neighborhood, not a full-map scan) matching <paramref name="isValid"/>, or null if none.</summary>
    public IEntity FindNearbyTarget(string mapId, Position anchor, double radius, Func<IEntity, bool> isValid)
    {
        foreach (var (candidate, _) in Candidates(mapId, anchor, radius, isValid))
            return candidate;

        return null;
    }

    /// <summary>
    /// <see cref="FindNearbyTarget"/>'s sibling that returns the NEAREST live entity matching
    /// <paramref name="isValid"/> within <paramref name="radius"/> of <paramref name="anchor"/> instead of the
    /// first one the grid happens to enumerate — both are built on the same <see cref="Candidates"/> enumeration, so they
    /// cannot drift apart on what counts as a candidate. Ties go to whichever the grid
    /// yields first. Read-only; used by <see cref="AutoBattleController"/> (the player-side "seek the closest
    /// monster" scan), whereas the NPC behaviors keep their first-match semantics unchanged.
    /// </summary>
    public IEntity FindNearestTarget(string mapId, Position anchor, double radius, Func<IEntity, bool> isValid)
    {
        IEntity nearest = null;
        var nearestDistance = double.MaxValue;

        foreach (var (candidate, distance) in Candidates(mapId, anchor, radius, isValid))
        {
            if (distance >= nearestDistance) continue;
            nearest = candidate;
            nearestDistance = distance;
        }

        return nearest;
    }

    /// <summary>The spatial-grid neighborhood of <paramref name="anchor"/> (not a full-map scan), in grid order, reduced to the live (not <see cref="IEntity.Destroyed"/>, not a dead actor's lingering corpse) entities matching <paramref name="isValid"/> that lie within <paramref name="radius"/> of it, each with its distance. Lazy.</summary>
    private IEnumerable<(IEntity Entity, double Distance)> Candidates(string mapId, Position anchor, double radius, Func<IEntity, bool> isValid)
    {
        foreach (var other in _grid.GetNearby(mapId, anchor))
        {
            if (other.Destroyed) continue;
            if (other is IActor { } actor && actor.IsDead()) continue; // a corpse lies in the grid for a while but is nobody's target
            if (!isValid(other)) continue;
            var distance = CombatController.Distance(anchor, other.Position);
            if (distance > radius) continue;
            yield return (other, distance);
        }
    }

    /// <summary>
    /// Wakes every live ally in <paramref name="allies"/> (other than <paramref name="source"/> itself)
    /// that isn't already <see cref="AggroState.IsAggroed"/> (and is not <see cref="NpcParams.Harmless"/>) onto <paramref name="attacker"/> — delegating
    /// straight to a fresh <see cref="AttackBehavior"/>, same hand-off every other aggro trigger in this
    /// codebase uses. <paramref name="alertRadius"/> defaults to unconditional (every matching ally,
    /// regardless of distance) — callers pass a finite value to bound it, e.g. a spawner pack's own
    /// <see cref="PoiSpawnerParams.AlertRadius"/> or <see cref="OnVillagerDamaged"/>'s <see cref="VillageAlarmRadius"/>.
    /// </summary>
    public void AlertAllies(IEnumerable<NpcActor> allies, NpcActor source, IActor attacker, double alertRadius = double.PositiveInfinity)
    {
        foreach (var mate in allies)
        {
            if (mate.Id == source.Id) continue;
            if (mate.Destroyed || mate.IsDead() || mate.Aggro.IsAggroed || mate.Template.Params.Harmless) continue;
            if (!double.IsPositiveInfinity(alertRadius) && CombatController.Distance(source.Position, mate.Position) > alertRadius) continue;

            mate.BehaviorCtx.Delegate(new AttackBehavior(attacker));
        }
    }

    /// <summary>
    /// The village-wide guard alarm: any live <see cref="NpcKind.Guard"/> within <see cref="VillageAlarmRadius"/>
    /// of a damaged non-<see cref="NpcKind.Monster"/> NPC (Civilian/Merchant/Guard — a "village resident")
    /// converges on whoever landed the hit — attacking any villager raises that villager's own city's
    /// garrison, not just that villager's own reaction (if it has one). Bounded rather than every Guard on
    /// the map: an unconditional alert (this method's behavior before the radius existed) pulled every gate
    /// guard of a multi-settlement map off their post for a single fight anywhere on it — see BUGS.md's "Village-wide
    /// guard alarm has no per-city scope or distance cap" entry.
    /// <see cref="CombatController.ApplyDamage"/>/<see cref="CombatController.ReportDamage"/> both invoke the
    /// target's own <c>onDamaged</c> hook (e.g. <see cref="GuardBehavior.OnDamaged"/>'s immediate fight-back)
    /// before publishing this event, so a directly-hit Guard has already gone <see cref="AggroState.IsAggroed"/>
    /// by the time this runs and correctly isn't re-delegated a second <see cref="AttackBehavior"/> — every
    /// other nearby Guard still gets alerted.
    /// </summary>
    private void OnVillagerDamaged(ActorDamaged e)
    {
        if (e.Attacker == null || e.Target is not NpcActor target) return;
        if (target.Template.Params.Kind == NpcKind.Monster) return;

        var guards = _entities.Npcs.Where(n => !n.Destroyed && n.MapId == target.MapId && n.Template.Params.Kind == NpcKind.Guard);
        AlertAllies(guards, target, e.Attacker, VillageAlarmRadius);
    }
}
