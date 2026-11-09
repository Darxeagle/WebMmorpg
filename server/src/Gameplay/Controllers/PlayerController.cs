using System;

/// <summary>Tunables for orphaned players (see <see cref="PlayerActor.Orphaned"/>) — kept out of the controller body in the same Config shape as <see cref="AutoBattleConfig"/>/<see cref="FlagConfig"/>.</summary>
public class OrphanConfig
{
    /// <summary>The longest an orphaned player stays in the world with nobody attached, counted from the moment its connection was lost: 7 days. At expiry Auto-battle is stopped with reason "timeout" and the actor is removed (with the final flush).</summary>
    public long MaxOrphanMs { get; init; } = 7L * 24 * 60 * 60 * 1000;

    /// <summary>The longest an orphan's kill count (its <see cref="AwayLog"/>) waits to be saved: a kill schedules one save this far ahead unless one is already waiting. A restart loses at most this much of the count.</summary>
    public long AwayFlushMs { get; init; } = 60_000;
}

/// <summary>
/// Gameplay-owned policy for active players: takes a character out of the world (<see cref="RemoveActor"/>),
/// decides what losing a connection means for its actor (<see cref="Detach"/>: removed, or kept as an ORPHAN
/// when Auto-battle is on — see <see cref="PlayerActor.Orphaned"/>), hands a returning connection back its
/// still-running actor (<see cref="Attach"/>), and runs the death policy (instant respawn at
/// <see cref="DefaultSpawnPos"/>) — entirely synchronous, no DB or network access. Storage/placement
/// of the actor itself lives on <see cref="EntityRegistry"/>; this class only decides when to add/
/// remove it there. Movement/combat commands against a live actor go straight from the caller to
/// <see cref="MovementController"/>/<see cref="CombatController"/>, resolving the actor via
/// <see cref="EntityRegistry"/> themselves rather than through wrapper methods here. Publishing
/// <see cref="ActorRespawned"/> on death is enough to clear any NPC aggro on this character —
/// <see cref="NpcBehaviorController"/> reacts to that event on its own, so this class doesn't need to
/// know it exists.
/// <see cref="Services.CharacterService"/> is the async bridge that resolves/loads characters via
/// <see cref="PlayerService"/> and registers/unregisters the resulting actor here.
///
/// <b>Orphans.</b> A character with Auto-battle enabled survives losing its socket: <see cref="Detach"/> keeps the
/// actor, flags it <see cref="PlayerActor.Orphaned"/> and arms a <see cref="OrphanConfig.MaxOrphanMs"/> timeout;
/// the driver keeps hunting, and everything it earns is credited and persisted by the same event-driven paths a
/// connected player's is (the owner-only sends just find no route and are skipped). An orphan ends in one of these
/// ways, all funnelled through the driver stopping: it dies ("died"), times out ("timeout"), finds an item that ends the fight ("found", see <see cref="ItemTemplate.StopsAutoBattle"/>), or a re-attached client switches it off — the first
/// ones remove the actor (<see cref="OnAutoBattleChanged"/>), the last one happens after <see cref="Attach"/> has already made it an
/// ordinary connected player. The removal is deferred by one tick: the driver's stop is published from inside
/// other controllers' event handling (<see cref="HandleDeath"/> still publishes <see cref="ActorTeleported"/>
/// after <see cref="ActorRespawned"/>), and removing the
/// actor mid-publish would let those trailing events resurrect a despawned player on other clients.
///
/// <b>The away log.</b> The same orphan period is recorded in <see cref="PlayerActor.Away"/> (<see cref="AwayLog"/>): opened in <see cref="Detach"/> with the level at that
/// moment, one more kill for every monster the orphan itself kills (the killing blow, the credit quests use), the time of its last level-up, the driver's stop reason and time when it stops. Every
/// change is published as <see cref="AwayLogChanged"/> for <see cref="PlayerService"/> to save: the opening, a level-up and the stop at once, kills at most every <see cref="OrphanConfig.AwayFlushMs"/>.
/// The log lives exactly as long as <see cref="PlayerActor.Orphaned"/>; the saved copy is cleared when a connection next reaches the hero (<see cref="CharacterService"/>).
/// </summary>
public class PlayerController
{
    public static readonly Position DefaultSpawnPos = new(400, 300, 0);

    private readonly EntityRegistry _entities;
    private readonly MovementController _movement;
    private readonly GameEventBus _events;
    private readonly SpatialGridController _grid;
    private readonly SkillsController _skills;
    private readonly InteractMovementController _interact;
    private readonly AutoBattleController _autoBattle;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly OrphanConfig _orphanConfig;
    private readonly EffectsController _effects;

    public PlayerController(EntityRegistry entities, MovementController movement, GameEventBus events, SpatialGridController grid,
        SkillsController skills, InteractMovementController interact, AutoBattleController autoBattle,
        TickScheduler scheduler, TickClock clock, OrphanConfig orphanConfig, EffectsController effects)
    {
        _effects = effects;
        _entities = entities;
        _movement = movement;
        _events = events;
        _grid = grid;
        _skills = skills;
        _interact = interact;
        _autoBattle = autoBattle;
        _scheduler = scheduler;
        _clock = clock;
        _orphanConfig = orphanConfig;

        events.Subscribe<ActorDamaged>(OnActorDamaged);
        events.Subscribe<AutoBattleChanged>(OnAutoBattleChanged);
        events.Subscribe<PlayerLeveledUp>(OnPlayerLeveledUp);
    }

    /// <summary>Reacts to a lethal hit on one of our own players — <see cref="CombatController.ApplyDamage"/> raises this for every hit regardless of who owns the target, same as <see cref="NpcController"/> reacting to it for NPC death.</summary>
    private void OnActorDamaged(ActorDamaged e)
    {
        if (!e.TargetDied) return;
        if (e.Target is PlayerActor actor)
            HandleDeath(actor);
        else if (e.Target is NpcActor && e.Attacker is PlayerActor { Orphaned: true } orphan)
            CountAwayKill(orphan);
    }

    /// <summary>
    /// Full removal: stops whatever the actor has in flight (attack/cast and any gather or other interaction —
    /// before it disappears, so a scheduler-invoked <see cref="SkillsController"/> step can never run against a
    /// half-removed player), drops it from storage and the grid, and publishes its despawn (which is also what makes
    /// <see cref="PlayerService"/> flush the character's state to the DB and <see cref="AutoBattleController"/> drop
    /// any driver state). No-op if the character has no active actor.
    /// </summary>
    public void RemoveActor(int characterId)
    {
        var actor = _entities.GetPlayer(characterId);
        if (actor == null) return;

        _skills.Cancel(actor);
        _interact.Cancel(actor.Id);
        EndOrphanState(actor);

        _entities.RemovePlayer(characterId);
        var lastPos = _movement.InterruptMovement(actor);
        _events.Publish(new ActorDespawned(actor, lastPos));
    }

    /// <summary>
    /// The connection behind <paramref name="characterId"/> is gone (socket closed, or the player left the character).
    /// With Auto-battle enabled the actor is kept as an ORPHAN — nothing is cancelled, the driver and every cast
    /// carry on, and the <see cref="OrphanConfig.MaxOrphanMs"/> timeout starts; otherwise it is removed
    /// (<see cref="RemoveActor"/>). No-op if there is no such actor or it is already orphaned.
    /// </summary>
    public void Detach(int characterId)
    {
        var actor = _entities.GetPlayer(characterId);
        if (actor == null || actor.Orphaned) return;

        if (!actor.AutoBattle.Enabled)
        {
            RemoveActor(characterId);
            return;
        }

        actor.Orphaned = true;
        var timeoutTick = _clock.CurrentTick + TickMath.ToTicks(_orphanConfig.MaxOrphanMs, _clock.TickLengthMs);
        actor.OrphanTimeoutId = _scheduler.Schedule(timeoutTick, () => OnOrphanTimeout(actor));
        actor.Away = new AwayLog(DateTime.UtcNow, actor.Level, Kills: 0, StopReason: null, StoppedUtc: null);
        _events.Publish(new AwayLogChanged(actor, actor.Away));
    }

    /// <summary>
    /// A connection has just been routed to <paramref name="actor"/> (a returning client reaching its orphan, or a
    /// takeover of a live character from another connection): it is no longer an orphan — its timeout is cancelled — and
    /// everything currently in its view is announced to the new connection again (<see cref="SpatialGridController.RepublishVisibility"/>;
    /// the world told its previous connection, or nobody, about all of it, and an actor standing still never crosses a cell
    /// boundary to trigger the grid's own diff). The actor itself is untouched: same object, same HP/mana/cooldowns/buffs,
    /// Auto-battle still running — the client learns that from the status packet in its spawn burst.
    /// </summary>
    public void Attach(PlayerActor actor)
    {
        EndOrphanState(actor);
        _grid.RepublishVisibility(actor);
    }

    /// <summary>Orphan bookkeeping off: the flag cleared, the timeout and any waiting away-kills save cancelled, the away log dropped (what it held was already published).</summary>
    private void EndOrphanState(PlayerActor actor)
    {
        if (actor.OrphanTimeoutId.HasValue) _scheduler.Cancel(actor.OrphanTimeoutId.Value);
        actor.OrphanTimeoutId = null;
        CancelAwayFlush(actor);
        actor.Away = null;
        actor.Orphaned = false;
    }

    /// <summary>The orphan itself killed a monster: one more kill in its away log, and a save of the count scheduled <see cref="OrphanConfig.AwayFlushMs"/> ahead unless one is already waiting. Nothing counts once the driver has stopped.</summary>
    private void CountAwayKill(PlayerActor orphan)
    {
        if (orphan.Away is not { StopReason: null } log) return;

        orphan.Away = log with { Kills = log.Kills + 1 };
        orphan.AwayFlushId ??= _scheduler.Schedule(_clock.CurrentTick + TickMath.ToTicks(_orphanConfig.AwayFlushMs, _clock.TickLengthMs), () => FlushAwayLog(orphan));
    }

    /// <summary>An orphan gained a level: the moment goes into its away log and is published at once (a level-up is rare), together with the kills counted so far.</summary>
    private void OnPlayerLeveledUp(PlayerLeveledUp e)
    {
        if (e.Owner.Away is not { } log) return;

        e.Owner.Away = log with { LastLevelUpUtc = DateTime.UtcNow };
        _events.Publish(new AwayLogChanged(e.Owner, e.Owner.Away));
    }

    /// <summary>The waiting save of the kill count is due (it is cancelled whenever the orphan ends, so the actor is still an orphan here).</summary>
    private void FlushAwayLog(PlayerActor orphan)
    {
        orphan.AwayFlushId = null;
        if (orphan.Away != null) _events.Publish(new AwayLogChanged(orphan, orphan.Away));
    }

    /// <summary>The orphan's driver stopped for <paramref name="reason"/>: the first stop is recorded with its time and published at once (the actor is removed a tick later, so nothing may wait), together with the kills counted so far.</summary>
    private void RecordAwayStop(PlayerActor orphan, string reason)
    {
        if (orphan.Away is not { StopReason: null } log) return;

        CancelAwayFlush(orphan);
        orphan.Away = log with { StopReason = reason, StoppedUtc = DateTime.UtcNow };
        _events.Publish(new AwayLogChanged(orphan, orphan.Away));
    }

    private void CancelAwayFlush(PlayerActor actor)
    {
        if (actor.AwayFlushId.HasValue) _scheduler.Cancel(actor.AwayFlushId.Value);
        actor.AwayFlushId = null;
    }

    /// <summary>The orphan outlived <see cref="OrphanConfig.MaxOrphanMs"/>: stop the driver ("timeout"); <see cref="OnAutoBattleChanged"/> then removes the actor.</summary>
    private void OnOrphanTimeout(PlayerActor actor)
    {
        actor.OrphanTimeoutId = null;
        if (!actor.Orphaned) return;

        if (actor.AutoBattle.Enabled) _autoBattle.Disable(actor, AutoBattleController.ReasonTimeout); // publishes the stop, which schedules the removal
        else ScheduleOrphanRemoval(actor); // the invariant was broken (driver already off, nothing will announce it): don't let the orphan live forever
    }

    /// <summary>The driver of an orphan stopped (death, timeout, error): the stop goes into its away log, and since nobody is attached to ask for it back, the actor goes too.</summary>
    private void OnAutoBattleChanged(AutoBattleChanged e)
    {
        if (e.Enabled || !e.Owner.Orphaned) return;

        RecordAwayStop(e.Owner, e.Reason);
        ScheduleOrphanRemoval(e.Owner);
    }

    private void ScheduleOrphanRemoval(PlayerActor actor) =>
        _scheduler.Schedule(_clock.CurrentTick + 1, () => RemoveOrphan(actor));

    /// <summary>Re-checked when it runs: a client may have attached in the meantime (then the actor is an ordinary player again and stays), or the actor may already be gone.</summary>
    private void RemoveOrphan(PlayerActor actor)
    {
        if (!actor.Orphaned || actor.AutoBattle.Enabled) return;
        if (!ReferenceEquals(_entities.GetPlayer(actor.Id), actor)) return;
        RemoveActor(actor.Id);
    }

    /// <summary>Instant-respawn death policy: teleports to full HP at the dying player's own current map's authored "Spawn" point (falling back to <see cref="DefaultSpawnPos"/> if that map has none) — never a different map than the one they died on. No timed cycle. Every buff/debuff is cleared first, so a Root/Fear/Slow/DoT does not follow the player into the next life.</summary>
    private void HandleDeath(PlayerActor actor)
    {
        _movement.InterruptMovement(actor);
        _effects.ClearAllBuffs(actor);
        var deathPos = actor.Movement.Pos;
        var respawnPos = MapData.GetSpawnPosition(actor.MapId, DefaultSpawnPos);
        actor.Movement.Pos = respawnPos;
        actor.Health.Hp = actor.Health.MaxHp;

        _grid.Update(actor, respawnPos);

        _events.Publish(new ActorRespawned(actor));
        _events.Publish(new ActorTeleported(actor, actor.MapId, deathPos, respawnPos));
    }
}
