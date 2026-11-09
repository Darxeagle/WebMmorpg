using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

/// <summary>
/// Reacts to <see cref="TriggerController"/>'s geometry events for every <see cref="TriggerType.Hazard"/>
/// row, executing whichever effect its own <see cref="TriggerTemplate.SubType"/>/<see cref="TriggerTemplate.Value"/>/
/// <see cref="TriggerTemplate.Params"/> describe (see <see cref="TriggerSubType"/>'s doc comment for the
/// full table) — <see cref="TriggerController"/> itself never knows what firing means, this class is the
/// only consumer that does for Hazard rows. Continuous SubTypes (DamageOverTime/SlowMovement/WindZone/
/// BuffZone) start a per-actor task (or, for SlowMovement/BuffZone, apply a buff) on <see cref="TriggerEntered"/>
/// and stop it on <see cref="TriggerExited"/>; one-shot SubTypes (SpawnAmbush/DamageBurst) act once on
/// <see cref="TriggerFired"/>.
/// </summary>
public class HazardController
{
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly EntityRegistry _entities;
    private readonly GameEventBus _events;
    private readonly MovementController _movement;
    private readonly EffectsController _effects;
    private readonly NpcController _npcs;

    /// <summary>An "infinite" buff duration for SlowMovement/BuffZone — HazardController explicitly manages both buffs' lifecycle itself (removed the instant the last relevant zone is exited, via <see cref="StopEffect"/>), so this only needs to comfortably outlast any real session; not left to expire on its own the way a skill/attack's own duration-driven buffs are.</summary>
    private const long InfiniteBuffDurationMs = 24 * 60 * 60 * 1000L;

    /// <summary>Per (actorId, rowId) the scheduled repeat's current handle — DamageOverTime/WindZone only. Cancelled on exit/disable.</summary>
    private readonly Dictionary<(int actorId, int rowId), Guid> _scheduledTasks = new();
    /// <summary>SlowMovement only — every zone currently slowing a given actor (rowId -> that row's magnitude), so leaving one of several overlapping slow zones recomputes the "hazard_slow" buff's Power from whichever remain instead of just removing it outright.</summary>
    private readonly Dictionary<int, Dictionary<int, double>> _activeSlowByActor = new();
    /// <summary>Every actor currently trigger-side-inside a given row, independent of that row's enabled state — see <see cref="SetEnabled"/> for why this has to be tracked separately from the active task/slow-contribution bookkeeping above.</summary>
    private readonly Dictionary<int, HashSet<int>> _insideByRow = new();
    /// <summary>The row last seen for a given TemplateId, cached off whichever <see cref="TriggerEntered"/>/<see cref="TriggerExited"/>/<see cref="TriggerFired"/> carried it — <see cref="SetEnabled"/> needs a row to re-run <see cref="StartEffect"/>/<see cref="StopEffect"/> against, and reading it back from <see cref="GameData"/> would silently no-op for a hand-built row a test fed straight into <see cref="TriggerController.SweepTrigger"/> without ever registering it there.</summary>
    private readonly Dictionary<int, TriggerTemplate> _knownRows = new();
    /// <summary>Runtime override on top of the static <see cref="GameData"/> rows — e.g. a Machinery-equivalent Interactable row shutting off its linked hazard. Every row is enabled by default; presence here means "currently forced off".</summary>
    private readonly HashSet<int> _disabledRowIds = new();

    public HazardController(TickScheduler scheduler, TickClock clock, EntityRegistry entities, GameEventBus events, MovementController movement, EffectsController effects, NpcController npcs)
    {
        _scheduler = scheduler;
        _clock = clock;
        _entities = entities;
        _events = events;
        _movement = movement;
        _effects = effects;
        _npcs = npcs;

        events.Subscribe<TriggerEntered>(OnTriggerEntered);
        events.Subscribe<TriggerExited>(OnTriggerExited);
        events.Subscribe<TriggerFired>(OnTriggerFired);
        events.Subscribe<TriggerEnteredNpc>(OnTriggerEnteredNpc);
        events.Subscribe<TriggerExitedNpc>(OnTriggerExitedNpc);
        events.Subscribe<ActorDespawned>(e => ClearActorBookkeeping(e.Entity.Id));
        events.Subscribe<ActorDied>(e => ClearActorBookkeeping(e.Actor.Id)); // a body lying in a hazard zone takes no more of it
    }

    /// <summary>
    /// Mirrors <see cref="TriggerController"/>'s own despawn cleanup (see that class's own doc comment on
    /// its <c>ClearMembership</c>) for this controller's parallel per-actor bookkeeping: a player who
    /// disconnects mid-hazard leaves a scheduled <see cref="StartPeriodicTask"/> callback with nothing to
    /// ever cancel it (its own liveness re-check is <c>player.Destroyed</c>, which — see BUGS.md's
    /// "IActor.Destroyed is never actually set" entry — never actually becomes true, so a DamageOverTime/
    /// WindZone task just keeps firing against the stale actor object forever), plus stale
    /// <see cref="_activeSlowByActor"/>/<see cref="_insideByRow"/> entries. The latter two are harmless by
    /// themselves once <see cref="TriggerController"/>'s own fix makes a returning player fire a fresh
    /// <see cref="TriggerEntered"/> again (<see cref="StartEffect"/> always operates on the live actor that
    /// event carries, not a stored reference) — cleared anyway so they don't grow unbounded across repeated
    /// connect/disconnect cycles for the same characterId.
    /// </summary>
    private void ClearActorBookkeeping(int actorId)
    {
        foreach (var key in _scheduledTasks.Keys.Where(k => k.actorId == actorId).ToList())
            StopPeriodicTask(key.actorId, key.rowId);
        _activeSlowByActor.Remove(actorId);
        foreach (var inside in _insideByRow.Values) inside.Remove(actorId);
    }

    private void OnTriggerEntered(TriggerEntered e)
    {
        var row = e.Row;
        if (row.TriggerType != TriggerType.Hazard) return;
        _knownRows[row.TemplateId] = row;

        if (!_insideByRow.TryGetValue(row.TemplateId, out var inside))
            _insideByRow[row.TemplateId] = inside = new HashSet<int>();
        inside.Add(e.Player.Id);

        if (_disabledRowIds.Contains(row.TemplateId)) return; // presence tracked either way — SetEnabled(true) resumes from it
        StartEffect(e.Player, row);
    }

    private void OnTriggerExited(TriggerExited e)
    {
        var row = e.Row;
        if (row.TriggerType != TriggerType.Hazard) return;
        _knownRows[row.TemplateId] = row;

        if (_insideByRow.TryGetValue(row.TemplateId, out var inside)) inside.Remove(e.Player.Id);
        if (_disabledRowIds.Contains(row.TemplateId)) return;
        StopEffect(e.Player.Id, row);
    }

    /// <summary>
    /// NPC-actor twin of <see cref="OnTriggerEntered"/> — only <see cref="TriggerSubType.BuffZone"/> has any
    /// NPC-side behavior today (see <see cref="TriggerEnteredNpc"/>'s own doc comment for why every Hazard
    /// row still gets published for a nearby NPC regardless). Deliberately doesn't share
    /// <see cref="_insideByRow"/>/<see cref="SetEnabled"/>'s bookkeeping — no location has authored a
    /// <see cref="TriggerSubType.ToggleHazard"/> fixture linked to an NPC-facing BuffZone row yet, so there's
    /// nothing to resume/force-stop for an NPC on a runtime enable/disable flip; add that symmetry if/when a
    /// location actually needs it.
    /// </summary>
    private void OnTriggerEnteredNpc(TriggerEnteredNpc e)
    {
        var row = e.Row;
        if (row.SubType != TriggerSubType.BuffZone) return; // the only SubType with NPC-side behavior so far
        if (_disabledRowIds.Contains(row.TemplateId)) return;

        if (!string.IsNullOrEmpty(row.Params.EnterBuffId))
            _effects.ApplyBuffByDuration(e.Npc, e.Npc, row.Params.EnterBuffId, InfiniteBuffDurationMs);
    }

    /// <summary>Inverse of <see cref="OnTriggerEnteredNpc"/> — same unconditional-remove-then-apply-exit shape as the player-side fix in <see cref="StopEffect"/>'s BuffZone case (see that method's own doc comment).</summary>
    private void OnTriggerExitedNpc(TriggerExitedNpc e)
    {
        var row = e.Row;
        if (row.SubType != TriggerSubType.BuffZone) return;
        if (_disabledRowIds.Contains(row.TemplateId)) return;

        if (!string.IsNullOrEmpty(row.Params.EnterBuffId))
            _effects.RemoveBuff(e.Npc, row.Params.EnterBuffId);
        if (!string.IsNullOrEmpty(row.Params.ExitBuffId))
            _effects.ApplyBuffByDuration(e.Npc, e.Npc, row.Params.ExitBuffId, InfiniteBuffDurationMs);
    }

    private void OnTriggerFired(TriggerFired e)
    {
        var row = e.Row;
        if (row.TriggerType != TriggerType.Hazard) return;
        if (_disabledRowIds.Contains(row.TemplateId)) return;

        switch (row.SubType)
        {
            case TriggerSubType.SpawnAmbush:
                var npcTemplate = GameData.GetNpc(int.Parse(row.Value));
                if (npcTemplate == null) break; // unauthored template id — no-op, same convention as an unauthored point
                var point = MapData.GetPointByName(row.LocationMapId, row.ZoneName);
                if (point == null) break;
                var count = row.Params.Count;
                for (var i = 0; i < count; i++)
                    _npcs.Spawn(npcTemplate, point.Position, row.LocationMapId);
                break;

            case TriggerSubType.DamageBurst:
                CombatController.ApplyDamage(_events, e.Player, attacker: null, damage: int.Parse(row.Value));
                break;
        }
    }

    /// <summary>
    /// Forces <paramref name="triggerTemplateId"/> on or off, independent of who's actually standing inside
    /// — e.g. a Machinery-equivalent Interactable row's <see cref="TriggerSubType.ToggleHazard"/> flipping a
    /// linked steam hazard. Re-enabling walks <see cref="_insideByRow"/> and restarts each still-present
    /// actor's effect as a fresh entry (grace timer restarts, slow re-applies) — the same "just noticed
    /// you're here" treatment the old always-polling sweep gave a re-enabled zone for a bystander who never
    /// physically left; without this, a player who never left would never get a fresh <see cref="TriggerEntered"/>
    /// to resume from, since <see cref="TriggerController"/>'s membership is independent of this class's
    /// enabled flag. Disabling walks the same set and force-stops each active effect without forgetting who's
    /// still there, so a later re-enable still finds them.
    /// </summary>
    public void SetEnabled(int triggerTemplateId, bool enabled)
    {
        var wasDisabled = _disabledRowIds.Contains(triggerTemplateId);
        if (enabled) _disabledRowIds.Remove(triggerTemplateId);
        else _disabledRowIds.Add(triggerTemplateId);
        if (enabled == !wasDisabled) return; // no actual state change

        if (!_insideByRow.TryGetValue(triggerTemplateId, out var inside) || inside.Count == 0) return; // nobody trigger-side-inside — nothing to (re)start/stop
        var row = _knownRows[triggerTemplateId]; // always populated by now — inside can't be non-empty without OnTriggerEntered having cached it first

        foreach (var actorId in inside)
        {
            var player = _entities.GetPlayer(actorId);
            if (player == null || player.Destroyed) continue;
            if (enabled) StartEffect(player, row);
            else StopEffect(actorId, row);
        }
    }

    private void StartEffect(PlayerActor player, TriggerTemplate row)
    {
        switch (row.SubType)
        {
            case TriggerSubType.DamageOverTime:
                // First application lands at max(GraceMs, TickMs) after entry, not GraceMs alone — matches
                // the old sweep's _lastAppliedTick[key] = enteredTick initialization (grace and the first
                // tick interval both have to elapse, not just whichever is smaller).
                var firstDelayMs = Math.Max(row.Params.GraceMs, row.Params.TickMs);
                StartPeriodicTask(player, row, row.Params.TickMs, firstDelayMs, () =>
                    CombatController.ApplyDamage(_events, player, attacker: null, damage: (int)Math.Round(double.Parse(row.Value, CultureInfo.InvariantCulture))));
                break;

            case TriggerSubType.WindZone:
                var force = double.Parse(row.Value, CultureInfo.InvariantCulture);
                // Pushes immediately on entry, then every TickMs — same "leaving resets the cadence, a fresh
                // entry pushes right away" behavior the old always-polling sweep gave for free.
                StartPeriodicTask(player, row, row.Params.TickMs, firstDelayMs: 0, () => _movement.Displace(player, row.Params.Direction, force));
                break;

            case TriggerSubType.SlowMovement:
                if (!_activeSlowByActor.TryGetValue(player.Id, out var active))
                    _activeSlowByActor[player.Id] = active = new Dictionary<int, double>();
                active[row.TemplateId] = double.Parse(row.Value, CultureInfo.InvariantCulture);
                RecomputeSlowBuff(player, active);
                break;

            case TriggerSubType.BuffZone:
                if (!string.IsNullOrEmpty(row.Params.EnterBuffId))
                    _effects.ApplyBuffByDuration(player, player, row.Params.EnterBuffId, InfiniteBuffDurationMs);
                break;
        }
    }

    private void StopEffect(int actorId, TriggerTemplate row)
    {
        switch (row.SubType)
        {
            case TriggerSubType.DamageOverTime:
            case TriggerSubType.WindZone:
                StopPeriodicTask(actorId, row.TemplateId);
                break;

            case TriggerSubType.SlowMovement:
                if (_activeSlowByActor.TryGetValue(actorId, out var active))
                {
                    active.Remove(row.TemplateId);
                    var player = _entities.GetPlayer(actorId);
                    if (player != null) RecomputeSlowBuff(player, active);
                }
                break;

            case TriggerSubType.BuffZone:
                // See BUGS.md's "BuffZone is entirely non-functional" entry, secondary defect: EnterBuffId
                // must be removed unconditionally on exit, not only in the no-ExitBuffId branch — otherwise
                // swapping to an ExitBuffId leaves EnterBuffId still stacked alongside it forever.
                var exitTarget = _entities.GetPlayer(actorId);
                if (exitTarget == null) break;
                if (!string.IsNullOrEmpty(row.Params.EnterBuffId))
                    _effects.RemoveBuff(exitTarget, row.Params.EnterBuffId);
                if (!string.IsNullOrEmpty(row.Params.ExitBuffId))
                    _effects.ApplyBuffByDuration(exitTarget, exitTarget, row.Params.ExitBuffId, InfiniteBuffDurationMs);
                break;
        }
    }

    /// <summary>
    /// Most-restrictive-wins: if several SlowMovement rows overlap, the actor's "hazard_slow" buff carries
    /// the lowest of their magnitudes rather than stacking multiplicatively — removed outright once no zone
    /// remains, applied/refreshed with the recomputed Power otherwise (see
    /// <see cref="EffectsController.ApplyBuffByDuration"/>'s own doc comment on the shared/self-sourced
    /// framing this uses). Each row's own authored <c>Value</c> (and so each entry in <paramref name="active"/>)
    /// is a direct multiplier, e.g. "0.5" = half speed — the Sheet-authoring convention this SubType has
    /// always used — while a Slow buff's Power is <see cref="MovementController.SlowFactor"/>'s percent-delta
    /// convention (-30 = 30% slower), so the min multiplier is converted once here: <c>(m - 1) * 100</c>
    /// turns 0.5 into -50, which <see cref="MovementController.SlowFactor"/> turns right back into 0.5.
    /// </summary>
    private void RecomputeSlowBuff(PlayerActor player, Dictionary<int, double> active)
    {
        if (active.Count == 0) { _effects.RemoveBuff(player, "hazard_slow"); return; }

        var multiplier = active.Values.Min();
        _effects.ApplyBuffByDuration(player, player, "hazard_slow", InfiniteBuffDurationMs, power: (float)((multiplier - 1.0) * 100.0));
    }

    private void StartPeriodicTask(PlayerActor player, TriggerTemplate row, long tickMs, long firstDelayMs, Action apply)
    {
        var key = (player.Id, row.TemplateId);

        void Tick()
        {
            // A task is purely scheduler-driven, unlike the old always-polling sweep — re-validate the actor
            // is still alive and still on the row's map before every application, the same cutoff the old
            // sweep gave for free by simply no longer iterating a departed/disconnected player.
            if (player.Destroyed || player.MapId != row.LocationMapId) { StopPeriodicTask(player.Id, row.TemplateId); return; }

            apply();
            var nextTick = _clock.CurrentTick + TickMath.ToTicks(tickMs, _clock.TickLengthMs);
            _scheduledTasks[key] = _scheduler.Schedule(nextTick, Tick);
        }

        // A zero delay (WindZone) applies synchronously, right here — TickScheduler.Schedule only ever fires
        // on a *later* FireDue pass (see GameLoop.Tick: increments CurrentTick, then fires what's due), so
        // scheduling for "now" would still land one tick late and break the "pushes the instant it's
        // noticed, no grace for a gust" contract StartEffect's WindZone case promises.
        if (firstDelayMs <= 0) Tick();
        else
        {
            var firstTick = _clock.CurrentTick + TickMath.ToTicks(firstDelayMs, _clock.TickLengthMs);
            _scheduledTasks[key] = _scheduler.Schedule(firstTick, Tick);
        }
    }

    private void StopPeriodicTask(int actorId, int rowId)
    {
        var key = (actorId, rowId);
        if (_scheduledTasks.Remove(key, out var id)) _scheduler.Cancel(id);
    }
}
