using System;

/// <summary>Tunable knobs for <see cref="FlagController"/> — thin single-constant config, same DI-consistency pattern as <see cref="CombatConfig"/>/<see cref="BuffTickConfig"/>.</summary>
public class FlagConfig
{
    /// <summary>
    /// How long a Flagged window lasts since the last flag-triggering hit, in real ms. Each new
    /// flag-triggering hit against/by the same player refreshes (extends), not stacks, the window — see
    /// <see cref="FlagController.Flag"/>. 20s: long enough that a short scuffle keeps everyone involved
    /// mutually attackable through to its natural end, short enough that walking away afterward doesn't
    /// leave you flagged indefinitely. A tunable balance number, not derived from anything else.
    /// </summary>
    public long FlagDurationMs { get; init; } = 20_000;
}

/// <summary>
/// Owns the PvP Flag/PK mechanic — see <see cref="PlayerActor.Flag"/>/<see cref="FlagState"/>'s own doc
/// comments for the shape, and <see cref="CombatService"/>'s <c>IsAttackable(PlayerActor, bool)</c> overload
/// for the attackability gate this state actually drives (a force attack, OR a target that's already
/// Flagged/PK, is what lets a hit land against a player in the first place — this class only reacts to a
/// hit that already landed, never decides whether one was allowed to).
///
/// Reacts to every landed hit (<see cref="ActorDamaged"/>, published by <see cref="CombatController.ApplyDamage"/>/
/// <see cref="CombatController.ReportDamage"/> for every regular-attack/skill hit that lands, regardless of
/// source) — the same "subscribe, don't get called directly" convention <see cref="PlayerController"/>/
/// <see cref="NpcController"/> already use for their own <c>OnActorDamaged</c> reactions to the identical
/// event, narrowed here to the player-vs-player (or player-vs-Civilian/Guard, for the Flag half only — see
/// below) case; a hit involving an NPC on either side otherwise never touches this class at all, since only
/// <see cref="PlayerActor"/> carries a <see cref="FlagState"/> to begin with.
///
/// Two independent things happen on a landed hit from a <see cref="PlayerActor"/> attacker:
///  1. If the target is another player, OR a <see cref="NpcKind.Civilian"/>/<see cref="NpcKind.Guard"/> NPC
///     (the other existing use of <c>force</c> — see <see cref="CombatService.IsAttackable(NpcTemplate, bool)"/>,
///     which only ever lets a hit land on either via <c>force</c> in the first place, so reaching here at all
///     already implies that): the ATTACKER is (re)Flagged — see <see cref="Flag"/>. This is who "landed the hit," not
///     who got hit — a force-attacker becomes the one who's now fair game, and anyone who in turn lands a
///     force-free hit on THAT now-Flagged attacker becomes Flagged themselves the exact same way, letting the
///     status spread through a fight one landed hit at a time. Unconditional — happens whether or not this
///     particular hit was also the killing blow.
///  2. If the target is a player AND the hit was fatal: whether the KILLER becomes PK depends on whether the
///     victim was already Flagged-or-PK BEFORE this hit's own re-flag in step 1 above (both already made the
///     victim fair game without force, same as a fresh Flag would) — a Flagged/PK victim's death has no
///     further consequence for the killer; a victim who was neither makes the killer permanently PK (see
///     <see cref="MakePk"/>'s own doc comment for why there's no expiry/redemption here).
/// </summary>
public class FlagController
{
    private readonly GameEventBus _events;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly FlagConfig _config;

    public FlagController(GameEventBus events, TickScheduler scheduler, TickClock clock, FlagConfig config)
    {
        _events = events;
        _scheduler = scheduler;
        _clock = clock;
        _config = config;

        events.Subscribe<ActorDamaged>(OnActorDamaged);
    }

    private void OnActorDamaged(ActorDamaged e)
    {
        if (e.Attacker is not PlayerActor attacker) return; // only a player attacker's own hits ever touch Flag/PK state

        if (e.Target is PlayerActor target)
        {
            // Snapshot BEFORE this hit's own Flag(attacker) below — that call only ever changes the
            // ATTACKER's own FlagState, never the target's, so reading target.Flag here first is just
            // for clarity, not to race a mutation that could touch it.
            var targetWasFairGameAlready = target.Flag.IsFlagged || target.Flag.IsPk;

            Flag(attacker);

            if (e.TargetDied && !targetWasFairGameAlready) MakePk(attacker);
        }
        else if (e.Target is NpcActor npc && (npc.Template.Params.Kind == NpcKind.Civilian || npc.Template.Params.Kind == NpcKind.Guard))
        {
            // Reaching here at all already required force=true (see CombatService.IsAttackable's NpcTemplate
            // overload) — no PK/consequence rule for an NPC kill, just the attacker's own Flagged status.
            // Guard shares this branch with Civilian: attacking a friendly-looking sentry is exactly the kind
            // of act that should mark you as fair game — and once Flagged, GuardBehavior's own passive scan
            // (which already targets a Flagged/PK player) and AggroController's village-wide alarm both pick
            // that up on their own, no separate wiring needed here.
            Flag(attacker);
        }
    }

    /// <summary>
    /// (Re)Flags <paramref name="player"/> for <see cref="FlagConfig.FlagDurationMs"/> from now, cancelling
    /// and rescheduling the pending un-flag callback (see <see cref="FlagState.UnflagScheduleId"/>'s own doc
    /// comment) rather than letting an earlier one fire early against the new, later deadline. Publishes
    /// <see cref="PlayerFlagChanged"/> unconditionally — even a refresh that was already Flagged still moves
    /// <c>FlagExpiresAtMs</c> further out, and nearby clients need the freshest expiry for their own local
    /// countdown, the same "every apply republishes, not just the first" precedent <see cref="BuffApplied"/>'s
    /// own doc comment documents for a buff refresh.
    /// </summary>
    public void Flag(PlayerActor player)
    {
        if (player.Flag.UnflagScheduleId is Guid pending) _scheduler.Cancel(pending);

        player.Flag.IsFlagged = true;
        player.Flag.FlagExpiresAtMs = WallClock.NowMs() + _config.FlagDurationMs;

        var expireTick = _clock.CurrentTick + TickMath.ToTicks(_config.FlagDurationMs, _clock.TickLengthMs);
        player.Flag.UnflagScheduleId = _scheduler.Schedule(expireTick, () => Unflag(player));

        _events.Publish(new PlayerFlagChanged(player, player.Flag.IsFlagged, player.Flag.IsPk, player.Flag.FlagExpiresAtMs));
    }

    /// <summary>The scheduled follow-up <see cref="Flag"/> arms — fires only if nothing refreshed/cancelled it first (a later <see cref="Flag"/> call cancels this exact callback via <see cref="FlagState.UnflagScheduleId"/>), so this always means the window genuinely lapsed with no further flag-triggering hit.</summary>
    private void Unflag(PlayerActor player)
    {
        player.Flag.IsFlagged = false;
        player.Flag.UnflagScheduleId = null;
        _events.Publish(new PlayerFlagChanged(player, player.Flag.IsFlagged, player.Flag.IsPk, player.Flag.FlagExpiresAtMs));
    }

    /// <summary>Permanently marks <paramref name="player"/> PK — no expiry/decay/redemption mechanic in this pass (see the brief this feature was built from); once true, only ever stays true. A no-op (no republish) if already PK, since nothing about the player's actual state changed.</summary>
    private void MakePk(PlayerActor player)
    {
        if (player.Flag.IsPk) return;
        player.Flag.IsPk = true;
        _events.Publish(new PlayerFlagChanged(player, player.Flag.IsFlagged, player.Flag.IsPk, player.Flag.FlagExpiresAtMs));
    }
}
