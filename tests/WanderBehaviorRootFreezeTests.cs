using Xunit;

/// <summary>
/// Self-directed bug hunt: <see cref="WanderBehavior.Step"/> unconditionally assumes
/// <see cref="MovementController.MoveTo"/> will either move the actor now or eventually call back via
/// <c>onArrived</c> (which is what reschedules the *next* <see cref="WanderBehavior.Step"/> via
/// <see cref="WanderBehavior.OnArrived"/>). But <c>MoveTo</c> silently no-ops — no movement, no
/// <c>onArrived</c> callback, nothing scheduled — whenever <c>ClaimsMovementControl</c> is true for the
/// actor (Root/Fear/Charging). If a wandering monster's periodic wander timer happens to fire while it's
/// Rooted (or Feared), that one <c>Step()</c> call is silently swallowed and nothing ever reschedules the
/// next one — the monster's wander loop dies forever, even long after the Root itself expires, unlike
/// every other actor whose movement resumes normally once a Root/Fear buff wears off.
/// </summary>
public class WanderBehaviorRootFreezeTests
{
    private static readonly NpcTemplate WanderingDummy = new(
        TemplateId: 601, Name: "WanderingDummy",
        Params: new NpcParams(Kind: NpcKind.Monster,
            Wander: new WanderParams(Radius: 50, PauseMinMs: 500, PauseMaxMs: 500)),
        Stats: new Stats { Health = 100, AttackDamage = 1, MovementSpeed = 60 });

    [Fact(Skip = "BUG: WanderBehavior.Step's MoveTo call is silently swallowed by ClaimsMovementControl (Root/Fear/Charging) with nothing to reschedule it — the wander loop dies forever, even long after the buff expires. See BUGS.md.")]
    public void Step_SwallowedByClaimsMovementControl_PermanentlyStallsTheWanderLoop_EvenAfterTheRootExpires()
    {
        using var bundle = TestServices.Build();
        var npc = bundle.Npcs.Spawn(WanderingDummy, new Position(1000, 1000, 0));

        // Poll in small increments until the first wander leg (started synchronously from
        // WanderBehavior.Enter) actually arrives (IsMoving flips false) — a fixed tick budget can't be
        // trusted to land exactly "arrived and still paused, not yet on a second leg": WanderPauseMs is
        // short (500ms/~15 ticks @ 33ms/tick) relative to a leg's own travel time, so a single big
        // AdvanceTicks call can just as easily land mid-way through an already-started SECOND leg.
        var arrived = false;
        for (var i = 0; i < 20 && !arrived; i++)
        {
            bundle.Loop.AdvanceTicks(5);
            arrived = !npc.Movement.IsMoving;
        }
        Assert.True(arrived, "expected a wander leg to have arrived within the poll budget");
        var settledPos = npc.Position;

        // Root the NPC directly (mirroring RootEffectTests' own "apply the buff straight onto Battle"
        // convention) — bypasses the InflictsRootMs/OnDamaged path entirely, exactly as a player's own
        // frost_nova/bog_snare root+damage combo would NOT reproduce (WanderBehavior.OnDamaged
        // immediately delegates to AttackBehavior on any damage, sidestepping this bug), but exactly as a
        // hypothetical pure-CC root (or a future BuffZone-driven one) would. Applied immediately after
        // detecting arrival, so it lands well before the next scheduled Step() (WanderPauseMs later).
        npc.Battle.ApplyEffectSingle(
            new BuffEffect { BuffId = "root", Duration = new StatValue(1.0f), Power = new StatValue(1) },
            1f, bundle.BattleCtx);
        Assert.True(npc.Battle.HasStatusEffect(StatusEffectKind.Root));

        // Advance well past the fixed 500ms wander pause — this is when WanderBehavior's scheduled
        // Step() fires, calls MoveTo, and (since the NPC is Rooted) gets silently refused.
        bundle.Loop.AdvanceTicks(20); // ~660ms
        Assert.False(npc.Movement.IsMoving, "MoveTo should have been refused outright while Rooted");
        Assert.Equal(settledPos, npc.Position);

        // Advance far past the Root's own 1-second duration, plus several more would-be wander cycles'
        // worth of time (pause + travel). A healthy wander loop would have resumed and moved again by now.
        bundle.BuffTicks.SweepActor(npc, 1.5f); // force the sweep that prunes the expired Root, same as RootEffectTests does
        Assert.False(npc.Battle.HasStatusEffect(StatusEffectKind.Root), "Root should be long expired by now");
        bundle.Loop.AdvanceTicks(300); // ~10s — several more wander cycles' worth, root long gone

        // Expected: a healthy wander loop resumes on its own once the Root wears off, same as every
        // other Root-affected mechanism recovers once the buff expires. Actual (the bug): the NPC is
        // still frozen exactly where it was the instant Root landed — nothing ever reschedules the next
        // Step(), so it never moves again for the rest of its lifetime.
        Assert.NotEqual(settledPos, npc.Position);
    }
}
