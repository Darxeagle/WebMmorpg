using System.Collections.Generic;
using NetTopologySuite.Geometries;

/// <summary>
/// The only remaining periodic sweep of the former six-controller family (HazardZones/WindZones/Triggers/
/// Fixtures/Machinery/TrackSigns, now one <c>Triggers</c> Sheet tab) — pure geometry/proximity detection,
/// with no idea what any row's effect actually does. Self-reschedules via <see cref="TickScheduler"/>
/// every <see cref="SweepIntervalMs"/> (<see cref="GameLoop"/> deliberately has no per-tick "iterate all
/// entities" step of its own), and for every swept row (everything except the two click-only Fixture
/// <see cref="TriggerSubType"/>s — see <see cref="IsSwept"/>) publishes <see cref="TriggerEntered"/>/
/// <see cref="TriggerExited"/> (continuous kinds, on transition only) or <see cref="TriggerFired"/>
/// (one-shot kinds, cooldown-gated). <see cref="HazardController"/> and <see cref="QuestController"/>
/// subscribe to these and decide what a matching row's own <see cref="TriggerTemplate.SubType"/>/
/// <see cref="TriggerTemplate.Value"/>/<see cref="TriggerTemplate.Params"/> mean — this class never reads
/// any of those three fields.
/// </summary>
public class TriggerController
{
    private const long SweepIntervalMs = 250;

    private static readonly GeometryFactory Factory = NetTopologySuite.NtsGeometryServices.Instance.CreateGeometryFactory();

    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly EntityRegistry _entities;
    private readonly GameEventBus _events;

    /// <summary>Every (actor, row) pair currently inside a continuous row's zone/radius — presence gates enter/exit event firing (only fires on the transition, not every sweep while lingering).</summary>
    private readonly HashSet<(int actorId, int triggerId)> _inside = new();
    /// <summary>NPC-actor twin of <see cref="_inside"/>, tracked separately since NPCs are only ever swept for <see cref="TriggerType.Hazard"/> rows (see <see cref="SweepContinuous"/>) — an NPC id and a player id can collide (see <see cref="ActorBase.Id"/>'s own doc comment on negative NPC ids only avoiding collision with positive player/character ids), so this can't safely share <see cref="_inside"/>'s keyspace.</summary>
    private readonly HashSet<(int npcId, int triggerId)> _insideNpc = new();
    /// <summary>Tick a one-shot row last fired — absent means never fired yet. A row whose <see cref="TriggerParams.CooldownMs"/> is 0 is also permanent: once present, it's spent forever.</summary>
    private readonly Dictionary<int, long> _lastFiredTick = new();

    public TriggerController(TickScheduler scheduler, TickClock clock, EntityRegistry entities, GameEventBus events)
    {
        _scheduler = scheduler;
        _clock = clock;
        _entities = entities;
        _events = events;

        events.Subscribe<ActorDespawned>(e => ClearMembership(e.Entity.Id));
        events.Subscribe<ActorDied>(e => ClearMembership(e.Actor.Id));
    }

    /// <summary>
    /// Clears a despawned (or, for an NPC, dead) actor's continuous-trigger membership (player disconnect/character-switch, or NPC
    /// death) — without this, an actor who leaves the world while standing inside a zone keeps a stale
    /// "already inside" entry in <see cref="_inside"/>/<see cref="_insideNpc"/> forever (nothing else ever
    /// removes it: the sweep's own <see cref="_inside"/> check only fires <see cref="TriggerExited"/> for an
    /// actor it's still iterating, and a removed actor drops out of <see cref="EntityRegistry.Players"/>/
    /// <see cref="EntityRegistry.Npcs"/> immediately, so it's simply never swept again to notice the exit).
    /// A returning player (same characterId, since ids are stable across sessions) who happens to still be
    /// standing in the same zone then never gets a fresh <see cref="TriggerEntered"/> — <see cref="_inside"/>.
    /// Add(key) sees the stale entry and treats it as a no-op — silently suppressing whatever the row's own
    /// effect is (e.g. a swamp's hazard_slow debuff never (re-)applying on login). Player and NPC ids never
    /// collide (see <see cref="ActorBase.Id"/>'s own doc comment), so checking both sets unconditionally is
    /// safe and simpler than branching on <see cref="IEntity.Type"/>.
    /// </summary>
    private void ClearMembership(int actorId)
    {
        _inside.RemoveWhere(key => key.actorId == actorId);
        _insideNpc.RemoveWhere(key => key.npcId == actorId);
    }

    /// <summary>Starts the recurring sweep. Call once at startup, after <see cref="MapData.Load"/>/<see cref="GameData.Load"/>.</summary>
    public void Start() => ScheduleSweep();

    private void ScheduleSweep()
    {
        var nextTick = _clock.CurrentTick + TickMath.ToTicks(SweepIntervalMs, _clock.TickLengthMs);
        _scheduler.Schedule(nextTick, Sweep);
    }

    private void Sweep()
    {
        foreach (var row in GameData.GetTriggers())
        {
            if (IsSwept(row.SubType)) SweepTrigger(row);
        }

        ScheduleSweep();
    }

    /// <summary>Zone-shaped rows: always continuous enter/exit (DamageOverTime/SlowMovement/WindZone/BuffZone/ZoneEnter), or one-shot+cooldown (ZoneTrigger) — see <see cref="TriggerSubType"/>'s doc comment for the full table. BuffZone was missing from both this and <see cref="IsContinuous"/> until this fix (see BUGS.md's "BuffZone is entirely non-functional" entry) — added alongside SlowMovement/DamageOverTime/WindZone since it shares their exact geometry/cadence.</summary>
    private static bool IsZoneShaped(TriggerSubType subType) => subType is
        TriggerSubType.DamageOverTime or TriggerSubType.SlowMovement or TriggerSubType.WindZone or TriggerSubType.BuffZone or
        TriggerSubType.ZoneEnter or TriggerSubType.ZoneTrigger;

    private static bool IsContinuous(TriggerSubType subType) => subType is
        TriggerSubType.DamageOverTime or TriggerSubType.SlowMovement or TriggerSubType.WindZone or TriggerSubType.BuffZone or
        TriggerSubType.ZoneEnter or TriggerSubType.PointEnter or TriggerSubType.Discover;

    /// <summary>The two click-only Fixture SubTypes are never swept — InteractableController places and resolves them directly, proximity plays no part.</summary>
    private static bool IsSwept(TriggerSubType subType) => subType is not (TriggerSubType.ShowLore or TriggerSubType.ToggleHazard);

    private readonly record struct RowGeometry(MapZone Zone, Position Point);

    private static RowGeometry? ResolveGeometry(TriggerTemplate row)
    {
        if (IsZoneShaped(row.SubType))
        {
            var zone = MapData.GetZoneByName(row.LocationMapId, row.ZoneName);
            return zone == null ? null : new RowGeometry(zone, null);
        }

        var point = MapData.GetPointByName(row.LocationMapId, row.ZoneName);
        return point == null ? null : new RowGeometry(null, point.Position);
    }

    private static bool IsInside(RowGeometry geometry, Position pos, double radius) =>
        geometry.Zone != null
            ? geometry.Zone.Geometry.Contains(Factory.CreatePoint(new Coordinate(pos.X, pos.Y)))
            : CombatController.InRange(pos, geometry.Point, radius);

    /// <summary>One row's worth of the sweep — public so tests can drive a specific row directly without needing it registered in <see cref="GameData"/>, same testability convention every predecessor controller used.</summary>
    public void SweepTrigger(TriggerTemplate row)
    {
        if (IsContinuous(row.SubType)) SweepContinuous(row);
        else SweepOneShot(row);
    }

    private void SweepContinuous(TriggerTemplate row)
    {
        var geometry = ResolveGeometry(row);
        if (geometry == null) return; // unauthored zone/point name — same "log-free no-op" convention every GameData-driven sweep step uses

        foreach (var player in _entities.Players)
        {
            if (player.Destroyed || player.MapId != row.LocationMapId) continue;

            var key = (player.Id, row.TemplateId);
            var inside = IsInside(geometry.Value, player.Position, row.Radius);

            if (inside)
            {
                if (_inside.Add(key)) // true only on a fresh entry — already-inside is a no-op
                    _events.Publish(new TriggerEntered(player, row));
            }
            else
            {
                if (_inside.Remove(key))
                    _events.Publish(new TriggerExited(player, row));
            }
        }

        // Hazard rows only (not Trigger/Fixture-typed ones — see TriggerEnteredNpc's own doc comment for
        // why): also sweep NPC actors through the same geometry, so e.g. a BuffZone flower can aura nearby
        // monsters (a Pixie), not just players. Kept out of the player loop above/its own _inside set since
        // an NPC id and a player id can collide (ActorBase.Id: NPCs get an auto-assigned negative id,
        // players arrive with a positive characterId — the two spaces don't collide with each other, but a
        // single HashSet<(int,int)> keyed just on id would conflate a negative NPC id with... nothing here
        // actually, since player ids are always positive — kept separate primarily for clarity/symmetry
        // with the player-side bookkeeping, not because of an actual collision risk).
        if (row.TriggerType != TriggerType.Hazard) return;

        foreach (var npc in _entities.Npcs)
        {
            if (npc.Destroyed || npc.IsDead() || npc.MapId != row.LocationMapId) continue; // a body lying in a zone is not swept as a live NPC (ActorDied cleared its membership)

            var key = (npc.Id, row.TemplateId);
            var inside = IsInside(geometry.Value, npc.Position, row.Radius);

            if (inside)
            {
                if (_insideNpc.Add(key))
                    _events.Publish(new TriggerEnteredNpc(npc, row));
            }
            else
            {
                if (_insideNpc.Remove(key))
                    _events.Publish(new TriggerExitedNpc(npc, row));
            }
        }
    }

    private void SweepOneShot(TriggerTemplate row)
    {
        if (_lastFiredTick.TryGetValue(row.TemplateId, out var lastFired))
        {
            var cooldownMs = row.Params.CooldownMs;
            if (cooldownMs <= 0) return; // one-shot, already spent forever
            if (_clock.CurrentTick - lastFired < TickMath.ToTicks(cooldownMs, _clock.TickLengthMs)) return; // still cooling down
        }

        var geometry = ResolveGeometry(row);
        if (geometry == null) return;

        PlayerActor triggeringPlayer = null;
        foreach (var player in _entities.Players)
        {
            if (player.Destroyed || player.MapId != row.LocationMapId) continue;
            if (!IsInside(geometry.Value, player.Position, row.Radius)) continue;
            triggeringPlayer = player;
            break; // fires at most once per sweep, against whichever in-range player is found first — a "trap catches whoever set it off" reading, not "hits everyone standing near it simultaneously"
        }
        if (triggeringPlayer == null) return;

        _lastFiredTick[row.TemplateId] = _clock.CurrentTick;
        _events.Publish(new TriggerFired(triggeringPlayer, row));
    }
}
