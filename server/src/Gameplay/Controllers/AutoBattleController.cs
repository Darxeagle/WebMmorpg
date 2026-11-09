using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

/// <summary>Tunable Auto-battle numbers — kept server-side (never on the wire) in the same Config/Controller shape as <see cref="ManaRegenConfig"/>/<see cref="SkillConfig"/>. Pixels are world units; every duration is converted to ticks once, at the point of use (<see cref="TickMath.ToTicks"/>), so nothing here depends on wall-clock time.</summary>
public class AutoBattleConfig
{
    /// <summary>How far from the anchor a monster may be to be picked as a target.</summary>
    public double SeekRadius { get; init; } = 500;

    /// <summary>How far the target or the player may stray from the anchor before the fight is abandoned (see <see cref="LeashBlacklistMs"/>).</summary>
    public double Leash { get; init; } = 500;

    /// <summary>The driver's own cadence — how often it looks at the world (the same 250 ms <see cref="AttackBehavior"/> weaves a monster's skill at).</summary>
    public long TickMs { get; init; } = 250;

    /// <summary>How long after the LAST movement packet (MoveRequest/MoveDir/StopMove) the driver stays out of the way — each held-stick keepalive re-arms it.</summary>
    public long MoveResumeMs { get; init; } = 1500;

    /// <summary>How long after any other manual action packet (attack, cast, gather, interact, ...) the driver stays out of the way — long enough for the action's effect to be visible to it.</summary>
    public long ActionResumeMs { get; init; } = 250;

    /// <summary>After a seek scan finds nothing, the next scan waits this long — an empty field isn't re-scanned every tick.</summary>
    public long ScanBackoffMs { get; init; } = 500;

    /// <summary>How long a target that dragged the fight beyond the leash is ignored.</summary>
    public long LeashBlacklistMs { get; init; } = 3000;

    /// <summary>How long a target the driver could not start hitting (<see cref="MaxEngageFailures"/> engages in a row ended without a landed hit — typically no line of sight) is ignored.</summary>
    public long EngageFailureBlacklistMs { get; init; } = 5000;

    /// <summary>Consecutive auto-attack engages against one target that end without the player landing a hit before that target is blacklisted.</summary>
    public int MaxEngageFailures { get; init; } = 3;

    /// <summary>The no-hit watchdog: how long the driver may work on one target without the player landing a single hit on it (counted from the engage, or from the last hit; time spent paused does not count) before it gives up on that target — cancels the cast it owns and blacklists the target for <see cref="EngageFailureBlacklistMs"/>. Catches the pursuit that never ends and never fails: a target the player cannot reach (water, a fence), so the approach loop just keeps rechecking.</summary>
    public long NoHitTimeoutMs { get; init; } = 10000;
}

/// <summary>What kind of manual input the network layer saw — see <see cref="AutoBattleController.NoteManualAction"/>.</summary>
public enum ManualActionKind
{
    /// <summary>A movement packet (MoveRequest, MoveDir, StopMove): the player is steering — the driver steps aside until a while after the LAST one.</summary>
    Move,

    /// <summary>Any other packet that takes the player's attention off the hunt (attack, cast, gather, pickup, talk, shop, fixture/machinery): a short hold, then the real state of the world (a manual fight, an interaction in progress) decides.</summary>
    Action,
}

/// <summary>
/// Marks a call to <see cref="AutoBattleController.Enable"/>/<see cref="AutoBattleController.Disable"/> as the answer to a
/// client's <c>SetAutoBattle</c> request: such a call ALWAYS publishes an <see cref="AutoBattleChanged"/> (even a
/// redundant or refused one) carrying <see cref="Ack"/> — the request's <c>clientTime</c>, null if it had none — and the
/// accepted rotation. Absent (null) for internal stops and for callers that are not answering a request.
/// </summary>
public readonly record struct AutoBattleReply(long? Ack);

/// <summary>
/// The server-side "play for me" driver: while a player's <see cref="AutoBattleState.Enabled"/> is set it seeks
/// the nearest monster around an anchor, fights it with the very same cast machinery a player's own click
/// would use (<see cref="SkillsController.StartAutoAttack"/>/<see cref="SkillsController.StartCast"/> — so
/// approach, cooldowns, mana, line of sight and the hit math are exactly the manual-play ones), re-targets
/// after each kill, retaliates against whatever is attacking the player, and weaves in the skills the client
/// marked. It is the player-side analogue of <see cref="AttackBehavior"/>: that class is NPC-bound
/// (<see cref="NpcBehaviorContext"/> holds an <see cref="NpcActor"/>), and generalizing the behavior stack to
/// <see cref="IActor"/> would touch every behavior, so this controller reuses the same building blocks
/// instead — <see cref="SkillsController"/>, <see cref="AggroController"/>, <see cref="TickScheduler"/> and the
/// bus events — and adds nothing to NPC semantics.
///
/// <b>Shape.</b> One self-rescheduling tick per enabled player every <see cref="AutoBattleConfig.TickMs"/>
/// (rescheduled FIRST, then the body runs inside try/catch, so one bad tick can never end the chain silently;
/// an exception stops the driver with reason "error"). All timing is in ticks. Nothing here is rate limited or
/// capped on purpose — robustness comes from the blacklists, not from limits.
///
/// <b>The tick</b> (see <c>Step</c>): (1) the actor is gone → drop silently; dead → idle. (2) A manual HOLD
/// armed by <see cref="NoteManualAction"/> → paused "moving". (3) The player is busy with something that is not
/// ours — a cast we did not start (a manual attack is ADOPTED, never overridden: "manual attack"/"casting"), an
/// interaction ("interacting"/"gathering") → paused; on leaving a pause the anchor is re-taken at the
/// player's current position. (4) The sticky target is kept while it lives, shares the map, is not blacklisted
/// and both it and the player are within the leash of the anchor (a breach cancels our cast and blacklists the
/// target for a few seconds; a player who strayed beyond the leash also re-anchors there). (5) No target:
/// first the nearest monster already attacking the player, then the nearest valid monster within the seek
/// radius of the anchor, else "seeking" with a scan back-off. (5b) The no-hit watchdog: a target the player
/// has landed no hit on for <see cref="AutoBattleConfig.NoHitTimeoutMs"/> (paused time not counted) is given
/// up — cast cancelled, target blacklisted — which is what ends the endless pursuit of an unreachable one.
/// (6) Nothing active → engage the auto-attack on
/// the target; if the previous engage died by itself without a hit, count a failure (3 → blacklist). (7) While
/// our auto-attack is the active cast, at most one marked skill per tick may replace it (off cooldown, enough
/// mana, applicable); the next tick re-engages the auto-attack — this is the driver's answer to BUGS.md's
/// "a skill cast permanently ends the player's auto-attack" (the cast slot is single), same idiom
/// <see cref="AttackBehavior.AttemptSkill"/> uses for monsters.
///
/// <b>Termination.</b> <see cref="Disable"/> (explicit off, or any of the reasons below) cancels the schedule
/// and the cast the driver OWNS (<see cref="AutoBattleState.OwnsCast"/>) — a fight the player started by hand
/// is left alone. The player's respawn ("died" — the player's attack otherwise survives the respawn)
/// and an error stop it with a status, and so does an item that ends the fight landing in the bag ("found", <see cref="OnItemAdded"/>); the player's actor being removed from the world
/// just cleans up silently (nobody left to tell). A dropped socket is NOT a removal while the driver is on: the
/// actor stays as an orphan and the driver keeps running (see <see cref="PlayerController.Detach"/>); the 7-day
/// orphan timeout is <see cref="PlayerController"/>'s timer, which stops the driver through <see cref="Disable"/>
/// with reason "timeout".
///
/// <b>Status.</b> Published as <see cref="AutoBattleChanged"/> only when the (enabled, status, reason, target)
/// tuple changes, plus once per toggle request (<c>ack</c>). Registered as a DI singleton and force-resolved at
/// startup (see <c>Program.cs</c>) so the bus subscriptions below are live.
/// </summary>
public class AutoBattleController
{
    public const string StatusSeeking = "seeking";
    public const string StatusFighting = "fighting";
    public const string StatusPaused = "paused";
    public const string StatusStopped = "stopped";

    public const string ReasonMoving = "moving";
    public const string ReasonCasting = "casting";
    public const string ReasonGathering = "gathering";
    public const string ReasonManualAttack = "manual attack";
    public const string ReasonInteracting = "interacting";
    public const string ReasonDied = "died";
    public const string ReasonTimeout = "timeout";
    public const string ReasonError = "error";
    public const string ReasonDead = "dead";

    /// <summary>The driver stopped because an item with <see cref="ItemTemplate.StopsAutoBattle"/> landed in the bag.</summary>
    public const string ReasonFound = "found";

    private readonly EntityRegistry _actors;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly GameEventBus _events;
    private readonly SkillsController _skills;
    private readonly AggroController _aggro;
    private readonly InteractMovementController _interact;
    private readonly AutoBattleConfig _config;
    private readonly ILogger<AutoBattleController> _logger;

    public AutoBattleController(EntityRegistry actors, TickScheduler scheduler, TickClock clock, GameEventBus events, SkillsController skills,
        AggroController aggro, InteractMovementController interact, AutoBattleConfig config, ILogger<AutoBattleController> logger = null)
    {
        _actors = actors;
        _scheduler = scheduler;
        _clock = clock;
        _events = events;
        _skills = skills;
        _aggro = aggro;
        _interact = interact;
        _config = config;
        _logger = logger ?? NullLogger<AutoBattleController>.Instance;

        events.Subscribe<ActorRespawned>(OnActorRespawned);
        events.Subscribe<ActorDespawned>(OnActorDespawned);
        events.Subscribe<ActorDamaged>(OnActorDamaged);
        events.Subscribe<ItemAdded>(OnItemAdded);
    }

    // ── public API (tick thread only, like every Gameplay controller) ───────────────────────────────────

    /// <summary>
    /// Turns Auto-battle on for <paramref name="player"/> — idempotent: enabling an already-running driver just
    /// replaces its rotation. <paramref name="skills"/> is the client's ordered rotation (slot order); null keeps
    /// the previous list, empty means basic attack only. Duplicates are dropped (first occurrence wins) and
    /// unknown template ids ignored; there is NO class filter and NO cap — whatever the client marked and the
    /// catalog knows is accepted (blink, charge and self buffs included). A dead player is refused
    /// (it stays off, and a stopped status with reason "dead" is always published) and any running driver is stopped.
    /// When <paramref name="reply"/> is given
    /// (the call answers a client request) one <see cref="AutoBattleChanged"/> carrying its ack and the accepted
    /// list is always published — also for a redundant or refused request — so the client is never left waiting;
    /// without it, only a real status change publishes. The outcome is read from <see cref="AutoBattleState.Enabled"/>
    /// and that event, like every other state change here.
    /// </summary>
    public void Enable(PlayerActor player, IReadOnlyList<int> skills = null, AutoBattleReply? reply = null)
    {
        var st = player.AutoBattle;
        if (skills != null) st.SkillIds = SanitizeSkills(skills);

        if (player.Destroyed || player.IsDead())
        {
            Disable(player, ReasonDead, reply ?? new AutoBattleReply(null)); // a refusal is always published
            return;
        }

        if (!st.Enabled)
        {
            ClearRuntime(st);
            st.Enabled = true;
            st.Anchor = player.Position;
            ScheduleTick(player, 1);
            Publish(player, st, StatusSeeking, "", null, reply);
        }
        else
        {
            // Redundant toggle (or a rotation change while running): answer with whatever is current.
            Publish(player, st, st.PublishedStatus, st.PublishedReason, st.PublishedTargetId, reply);
        }
    }

    /// <summary>
    /// Stops Auto-battle for <paramref name="player"/> with <paramref name="reason"/> ("" for a plain off, or one
    /// of the <c>Reason*</c> constants). Cancels the driver's schedule and — only if the driver OWNS the active
    /// cast — that cast. Harmless when already off: it publishes nothing unless <paramref name="reply"/> is given
    /// (a toggle request is always answered, even a redundant one).
    /// </summary>
    public void Disable(PlayerActor player, string reason = "", AutoBattleReply? reply = null)
    {
        var st = player.AutoBattle;
        if (st.Enabled)
        {
            Stop(player, st);
            Publish(player, st, StatusStopped, reason ?? "", null, reply);
        }
        else if (reply.HasValue)
        {
            Publish(player, st, StatusStopped, reason ?? "", null, reply);
        }
    }

    /// <summary>
    /// The network layer's pre-dispatch hook: the player just sent a packet of kind <paramref name="kind"/>, i.e.
    /// took manual control of something. Called (enqueued) BEFORE the packet's own handling so the single-threaded
    /// command queue arms the pause before any cancel or driver tick can run. A <see cref="ManualActionKind.Move"/>
    /// holds the driver until <see cref="AutoBattleConfig.MoveResumeMs"/> after the LAST such packet (each
    /// held-stick keepalive re-arms it; a lost StopMove simply expires); an <see cref="ManualActionKind.Action"/>
    /// holds it for <see cref="AutoBattleConfig.ActionResumeMs"/>. The cast the driver owns is cancelled on the spot
    /// and ownership handed back: most of these packets cancel the cast themselves anyway, and the interaction ones
    /// (which cancel nothing, they only start an approach on the actor's single approach slot) would otherwise be
    /// fought over by the driver's still-running swing — or leave it a zombie cast with a dead approach. No-op
    /// while Auto-battle is off.
    /// </summary>
    public void NoteManualAction(PlayerActor player, ManualActionKind kind)
    {
        var st = player.AutoBattle;
        if (!st.Enabled) return;

        var now = _clock.CurrentTick;
        if (kind == ManualActionKind.Move)
        {
            st.ResumeAtTick = Math.Max(st.ResumeAtTick, now + TicksFor(_config.MoveResumeMs));
            st.HoldReason = ReasonMoving;
        }
        else
        {
            var until = now + TicksFor(_config.ActionResumeMs);
            if (until > st.ResumeAtTick)
            {
                st.ResumeAtTick = until;
                st.HoldReason = null; // a longer movement hold, if any, keeps its own reason
            }
        }

        CancelOwnedCast(player, st);
        st.AutoEngaged = false; // the cast ending was the player's doing, not a failed engage
        MarkPaused(st);         // re-take the anchor once the hold lapses

        if (kind == ManualActionKind.Move) Publish(player, st, StatusPaused, ReasonMoving, null);
    }

    // ── the tick ─────────────────────────────────────────────────────────────────────────────────────────

    private void Tick(PlayerActor player)
    {
        var st = player.AutoBattle;
        st.TickId = null; // the callback that just fired
        if (!st.Enabled) return;

        // Reschedule FIRST: whatever Step does (or throws), the chain continues unless Disable ends it.
        ScheduleTick(player, TicksFor(_config.TickMs));

        try
        {
            Step(player, st);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Auto-battle tick failed for character {CharacterId}; stopping it", player.Id);
            try { Disable(player, ReasonError); }
            catch (Exception disableEx) { _logger.LogError(disableEx, "Auto-battle could not stop cleanly for character {CharacterId}", player.Id); }
        }
    }

    private void Step(PlayerActor player, AutoBattleState st)
    {
        var now = _clock.CurrentTick;

        // 1) The actor this driver belongs to was removed behind our back: clean up silently. Dead (a hand-built
        //    test actor; a real player respawns instantly and Disable("died") has already run): nothing to do.
        if (player.Destroyed || !ReferenceEquals(_actors.GetPlayer(player.Id), player)) { Drop(player); return; }
        if (player.IsDead()) return;

        // 2) A movement hold armed by NoteManualAction. The short post-action hold stays silent (no status flap).
        if (now < st.ResumeAtTick)
        {
            MarkPaused(st);
            if (st.HoldReason != null) Publish(player, st, StatusPaused, st.HoldReason, null);
            return;
        }

        // 3) Busy with something that is not ours: stay out of the way, never override.
        var hasCast = _skills.HasActiveCast(player);
        if (!hasCast) st.OwnsCast = false;
        var busy = ForeignActivity(player, st, hasCast);
        if (busy != null)
        {
            MarkPaused(st);
            Publish(player, st, StatusPaused, busy, null);
            return;
        }
        if (st.WasPaused)
        {
            st.WasPaused = false;
            st.Anchor = player.Position; // wherever the player ended up is the new home of the hunt
        }

        // 4) Sticky target.
        var target = st.TargetId.HasValue ? KeepTarget(player, st, now) : null;

        // 5) Pick one.
        if (target == null)
        {
            if (now < st.NextScanTick) { Publish(player, st, StatusSeeking, "", null); return; }

            target = Seek(player, st, now);
            if (target == null)
            {
                st.NextScanTick = now + TicksFor(_config.ScanBackoffMs);
                Publish(player, st, StatusSeeking, "", null);
                return;
            }
            st.TargetId = target.Id;
            st.AutoEngaged = false;
            st.NextScanTick = 0;
        }

        // 5b) The no-hit watchdog: a target the player has landed no hit on for NoHitTimeoutMs (the pursuit of an
        //     unreachable one never ends and never fails, so neither the leash nor the engage-failure count sees it)
        //     is given up on — the cast we own is cancelled and the target sits out a few seconds.
        if (st.NoHitDeadlineTick == 0)
        {
            st.NoHitDeadlineTick = now + TicksFor(_config.NoHitTimeoutMs);
        }
        else if (now >= st.NoHitDeadlineTick)
        {
            st.Blacklist[target.Id] = now + TicksFor(_config.EngageFailureBlacklistMs);
            ReleaseTarget(player, st);
            Publish(player, st, StatusSeeking, "", null);
            return;
        }

        // 6) Nothing active (KeepTarget may just have cancelled ours): start hitting the target.
        if (!_skills.HasActiveCast(player))
        {
            if (st.AutoEngaged)
            {
                // The previous auto-attack engage ended on its own, no hit landed, and the target still lives:
                // no line of sight, unreachable, ... One more strike toward the blacklist.
                var failures = st.EngageFailures.GetValueOrDefault(target.Id) + 1;
                if (failures >= _config.MaxEngageFailures)
                {
                    st.Blacklist[target.Id] = now + TicksFor(_config.EngageFailureBlacklistMs);
                    ReleaseTarget(player, st);
                    Publish(player, st, StatusSeeking, "", null);
                    return;
                }
                st.EngageFailures[target.Id] = failures;
            }

            _skills.StartAutoAttack(player, target.Id);
            if (!st.Enabled) return;
            st.AutoEngaged = true;
            st.OwnsCast = _skills.HasActiveCast(player);
            Publish(player, st, StatusFighting, "", target.Id);
            return; // at most one StartCast per tick
        }

        // 7) Our auto-attack is the active cast: the rotation may swap one marked skill in.
        Publish(player, st, StatusFighting, "", target.Id);
        if (st.SkillIds.Count > 0 && _skills.IsAutoAttacking(player))
            TryRotation(player, st, target);
    }

    /// <summary>The first marked skill that is off cooldown, affordable and applicable gets cast (at most one <see cref="SkillsController.StartCast"/> per tick). <see cref="SkillsController.StartCast"/> cancels the active swing BEFORE its own mana/line-of-sight checks and publishes a nearby-visible "cooldown" rejection per attempt, so cooldown and mana are pre-checked here instead of calling it blind. "Applicable": a targeted skill is aimed at the target, a ground skill at the target's position, a self-AoE only when the target stands inside its radius, a pure self cast (buff) whenever ready.</summary>
    private void TryRotation(PlayerActor player, AutoBattleState st, NpcActor target)
    {
        foreach (var skillId in st.SkillIds)
        {
            var ct = GameData.GetSkillCast(skillId);
            if (ct == null || ct.Params.CastShape == CastShape.AutoAttack) continue; // the swing is the driver's baseline, not a rotation entry
            if (!_skills.CanCast(player, ct)) continue; // not learned (yet): checked per tick, so a skill learned mid-fight starts working at once
            if (!_skills.CooldownReady(player, ct) || !_skills.CanAfford(player, ct)) continue;

            var p = ct.Params;
            int? targetId = null;
            Position ground = null;
            if (p.RequiresTarget) targetId = target.Id;
            else if (p.IsGroundTargeted) ground = target.Position;
            else if (p.CastShape == CastShape.SelfAoe && CombatController.Distance(player.Position, target.Position) > p.Radius) continue;

            _skills.StartCast(player, skillId, targetId, ground);
            if (!st.Enabled) return;
            st.AutoEngaged = false; // the swing was replaced on purpose; its absence next tick is not an engage failure
            st.OwnsCast = _skills.HasActiveCast(player);
            return;
        }
    }

    // ── target selection ─────────────────────────────────────────────────────────────────────────────────

    private NpcActor KeepTarget(PlayerActor player, AutoBattleState st, long now)
    {
        var npc = _actors.GetNpc(st.TargetId.Value);
        if (npc == null || npc.MapId != player.MapId || !SkillsController.IsValidEnemyTarget(player, npc) || IsBlacklisted(st, npc.Id, now))
        {
            ReleaseTarget(player, st);
            return null;
        }

        var playerStrayed = CombatController.Distance(st.Anchor, player.Position) > _config.Leash;
        if (playerStrayed || CombatController.Distance(st.Anchor, npc.Position) > _config.Leash)
        {
            // Pursuit dragged the fight too far from home: give this one up for a few seconds. If it was the
            // player who strayed (a kiting monster), the hunt continues from where the player stands — otherwise
            // every monster near the old anchor would be engaged and dropped in turn, one per tick.
            st.Blacklist[npc.Id] = now + TicksFor(_config.LeashBlacklistMs);
            ReleaseTarget(player, st);
            if (playerStrayed) st.Anchor = player.Position;
            return null;
        }

        return npc;
    }

    private NpcActor Seek(PlayerActor player, AutoBattleState st, long now)
    {
        PruneBlacklist(st, now);

        // A legal target regardless of position is exactly what a hand-cast skill may target (SkillsController.IsValidEnemyTarget, no
        // force): a living Monster — stationary "prop" monsters included; never a player, never a Civilian/Merchant/Guard,
        // never a node or loot.
        bool Valid(IEntity e) => e is NpcActor n && SkillsController.IsValidEnemyTarget(player, n) && !IsBlacklisted(st, n.Id, now);

        // Whoever is already hitting the player comes first (within the leash), then the nearest valid monster.
        var found = _aggro.FindNearestTarget(player.MapId, st.Anchor, _config.Leash, e => Valid(e) && ((NpcActor)e).Aggro.Target?.Id == player.Id)
                    ?? _aggro.FindNearestTarget(player.MapId, st.Anchor, _config.SeekRadius, Valid);
        return found as NpcActor;
    }

    private static bool IsBlacklisted(AutoBattleState st, int npcId, long now)
    {
        if (!st.Blacklist.TryGetValue(npcId, out var until)) return false;
        if (until > now) return true;
        st.Blacklist.Remove(npcId);
        return false;
    }

    private static void PruneBlacklist(AutoBattleState st, long now)
    {
        if (st.Blacklist.Count == 0) return;
        foreach (var id in st.Blacklist.Where(kv => kv.Value <= now).Select(kv => kv.Key).ToList())
            st.Blacklist.Remove(id);
    }

    /// <summary>Lets go of the sticky target: the cast the driver owns (aimed at it) is cancelled, and the per-target bookkeeping reset.</summary>
    private void ReleaseTarget(PlayerActor player, AutoBattleState st)
    {
        CancelOwnedCast(player, st);
        st.TargetId = null;
        st.AutoEngaged = false;
        st.NoHitDeadlineTick = 0;
        st.EngageFailures.Clear();
    }

    /// <summary>The driver is standing aside (a hold, a foreign cast, an interaction): the anchor is re-taken when it resumes, and the no-hit watchdog does not count the time away.</summary>
    private static void MarkPaused(AutoBattleState st)
    {
        st.WasPaused = true;
        st.NoHitDeadlineTick = 0;
    }

    /// <summary>Why the player is busy with something that is not the driver's, or null if nothing is: a cast the driver did not start (the player's own attack is ADOPTED — "manual attack" when it is an auto-attack, "casting" otherwise), or an interaction in progress ("gathering" for a resource node, "interacting" for everything else: pickup, talk, shop, fixture).</summary>
    private string ForeignActivity(PlayerActor player, AutoBattleState st, bool hasCast)
    {
        if (hasCast && !st.OwnsCast) return _skills.IsAutoAttacking(player) ? ReasonManualAttack : ReasonCasting;

        var interacting = _interact.ActiveIntentTarget(player.Id);
        if (interacting != null) return interacting is ResourceNodeEntity ? ReasonGathering : ReasonInteracting;

        return null;
    }

    // ── bus reactions ────────────────────────────────────────────────────────────────────────────────────

    /// <summary>The player died and instantly respawned: stop with "died" and cancel our attack — a player's attack otherwise survives the respawn (nothing else cancels it).</summary>
    private void OnActorRespawned(ActorRespawned e)
    {
        if (e.Actor is PlayerActor player && player.AutoBattle.Enabled) Disable(player, ReasonDied);
    }

    /// <summary>An item whose data says "a find ends the fight" (<see cref="ItemTemplate.StopsAutoBattle"/>) landed in the bag of a player whose driver is on: stop with <see cref="ReasonFound"/>. An orphan's stop goes into its away log like any other (<see cref="PlayerController"/>).</summary>
    private void OnItemAdded(ItemAdded e)
    {
        if (e.Owner.AutoBattle.Enabled && GameData.GetItem(e.Item.TemplateId)?.StopsAutoBattle == true)
            Disable(e.Owner, ReasonFound);
    }

    /// <summary>The player's actor was removed from the world (a removal with the driver still on: a direct <see cref="PlayerController.RemoveActor"/>; a disconnect or character switch never gets here while the driver is on — <see cref="PlayerController.Detach"/> orphans the actor instead, and an orphan's own end stops the driver first): nobody is left to tell, so just stop quietly — no status, but no stray schedule or cast either.</summary>
    private void OnActorDespawned(ActorDespawned e)
    {
        if (e.Entity is PlayerActor player && player.AutoBattle.Enabled) Drop(player);
    }

    /// <summary>Every hit the player lands proves the current engage works (resets its failure count); a KILL pulls the next tick forward to one tick from now so the next monster is engaged without a dead 250 ms gap.</summary>
    private void OnActorDamaged(ActorDamaged e)
    {
        if (e.Attacker is not PlayerActor player) return;
        var st = player.AutoBattle;
        if (!st.Enabled) return;

        st.EngageFailures.Remove(e.Target.Id);
        st.AutoEngaged = false;
        if (e.Target.Id == st.TargetId) st.NoHitDeadlineTick = _clock.CurrentTick + TicksFor(_config.NoHitTimeoutMs); // a landed hit proves the pursuit works: the no-hit window starts over

        if (e.TargetDied && e.Target is NpcActor && !(st.TickId.HasValue && st.NextTickAt <= _clock.CurrentTick + 1))
            ScheduleTick(player, 1);
    }

    // ── bookkeeping ──────────────────────────────────────────────────────────────────────────────────────

    /// <summary>Silent stop (the actor is gone, nobody is left to tell): the same <see cref="Stop"/> as <see cref="Disable"/>, then the published-status memory goes back to its defaults, no status is published.</summary>
    private void Drop(PlayerActor player)
    {
        var st = player.AutoBattle;
        Stop(player, st);
        st.ResetPublished();
    }

    /// <summary>The one stop sequence, shared by <see cref="Disable"/> (which then publishes) and <see cref="Drop"/> (which does not): the cast the driver owns is cancelled, the scheduled tick and all runtime state go, <see cref="AutoBattleState.Enabled"/> flips off.</summary>
    private void Stop(PlayerActor player, AutoBattleState st)
    {
        CancelOwnedCast(player, st);
        ClearRuntime(st);
        st.Enabled = false;
    }

    private void CancelOwnedCast(PlayerActor player, AutoBattleState st)
    {
        if (st.OwnsCast) _skills.Cancel(player);
        st.OwnsCast = false;
    }

    /// <summary>Cancels the scheduled tick (the scheduler is the controller's, not the state's) and clears the state's runtime fields (<see cref="AutoBattleState.ResetRuntime"/>).</summary>
    private void ClearRuntime(AutoBattleState st)
    {
        if (st.TickId.HasValue) _scheduler.Cancel(st.TickId.Value);
        st.ResetRuntime();
    }

    private void ScheduleTick(PlayerActor player, long delayTicks)
    {
        var st = player.AutoBattle;
        if (st.TickId.HasValue) _scheduler.Cancel(st.TickId.Value);
        st.NextTickAt = _clock.CurrentTick + Math.Max(1, delayTicks);
        st.TickId = _scheduler.Schedule(st.NextTickAt, () => Tick(player));
    }

    private long TicksFor(long ms) => TickMath.ToTicks(ms, _clock.TickLengthMs);

    private static List<int> SanitizeSkills(IEnumerable<int> skills)
    {
        var seen = new HashSet<int>();
        var accepted = new List<int>();
        foreach (var id in skills)
            if (GameData.GetSkillCast(id) != null && seen.Add(id)) accepted.Add(id);
        return accepted;
    }

    /// <summary>Publishes <see cref="AutoBattleChanged"/> if the status tuple differs from the last one published — or always when <paramref name="reply"/> is given (a toggle request is always answered), in which case its ack and the accepted rotation ride along.</summary>
    private void Publish(PlayerActor player, AutoBattleState st, string status, string reason, int? targetId, AutoBattleReply? reply = null)
    {
        var changed = st.PublishedEnabled != st.Enabled || st.PublishedStatus != status || st.PublishedReason != reason || st.PublishedTargetId != targetId;
        if (!changed && !reply.HasValue) return;

        st.PublishedEnabled = st.Enabled;
        st.PublishedStatus = status;
        st.PublishedReason = reason;
        st.PublishedTargetId = targetId;
        _events.Publish(new AutoBattleChanged(player, st.Enabled, status, reason, targetId, reply.HasValue ? st.SkillIds.ToArray() : null, reply?.Ack));
    }
}
