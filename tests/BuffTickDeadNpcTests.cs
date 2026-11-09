using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers a gap in <see cref="BuffTickController.Sweep"/>'s own liveness guard: it skips an actor only when
/// <c>actor.Destroyed</c> is true — but nothing anywhere in <c>server/src</c> ever sets <see cref="IEntity.Destroyed"/>
/// to true (confirmed via a whole-tree grep for <c>.Destroyed =</c>: zero hits), so that guard is dead code for
/// every actor, always. Every OTHER per-tick sweep in this codebase that could plausibly see a dead-but-not-yet-gone
/// NPC either sources its candidates from <see cref="SpatialGridController"/> (which a dead NPC IS actually removed
/// from, at death — see <see cref="NpcController.HandleDeath"/>'s own <c>_grid.Remove(n)</c>) or additionally checks
/// <see cref="EntityExtensions.IsDead"/> explicitly (e.g. <see cref="WanderBehavior.Scan"/>, <see cref="HuntJobBehavior.Scan"/>).
/// <see cref="BuffTickController.Sweep"/> does neither: it iterates the raw, ungated <see cref="EntityRegistry.Actors"/>
/// (which keeps a dead NPC forever — <see cref="NpcController.HandleDeath"/> never removes it from
/// <see cref="EntityRegistry"/>, only from the grid; only the later, ~20s-delayed <see cref="NpcController.Respawn"/>
/// touches it again), so a dead NPC keeps having <see cref="UnitModel.FireDueTicks"/>/<see cref="UnitModel.BuffDurationsStep"/>
/// run against it, unconditionally, for the entire dead-awaiting-respawn window. See BUGS.md ("BuffTickController.Sweep
/// keeps ticking a dead NPC's buffs...") for the full write-up. Skipped (known, filed, not yet fixed) — remove the
/// Skip once <c>BuffTickController.Sweep</c> actually excludes a dead actor to confirm the fix.
/// </summary>
public class BuffTickDeadNpcTests
{
    private const string KnownBug = "BUGS.md: 'BuffTickController.Sweep keeps ticking a dead NPC's buffs during its respawn-limbo window' — remove Skip once Sweep excludes IsDead() actors.";

    private const int ArcaneMissiles = 8; // real skills.json content: lands a burst hit + applies arcane_mark, a 6s/6-tick DoT

    private static readonly NpcTemplate Dummy = new(
        TemplateId: 9021, Name: "DeadSweepDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    [Fact(Skip = KnownBug)]
    public async Task DeadNpc_AwaitingRespawn_StopsHavingItsBuffTicked_InsteadOfSilentlyExpiringWhileGone()
    {
        using var bundle = TestServices.Build(buffTickConfig: new BuffTickConfig { SweepIntervalMs = 1000 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 310, 0));

        BuffExpired expired = null;
        bundle.Events.Subscribe<BuffExpired>(e => expired = e);

        bundle.BuffTicks.Start(); // first sweep at tick 31 (SweepIntervalMs=1000 -> ceil(1000/33)=31 ticks)

        // Lands the burst hit and applies arcane_mark (6s duration, 1s TickIntervalSeconds -> 6 ticks total)
        // at tick 27 — same timeline BuffTickControllerTests.ArcaneMark_... already establishes/verifies.
        await bundle.Skills.HandleCastStartAsync(1, ArcaneMissiles, dummy.Id, null);
        bundle.Loop.AdvanceTicks(27);
        Assert.Equal(1000 - 50, dummy.Health.Hp);
        Assert.Equal(1, dummy.Battle.GetBuffStacks("arcane_mark"));

        // Kill the dummy OUTRIGHT with a separate, big direct hit while arcane_mark still has its full 6s left.
        // NpcController.HandleDeath fires synchronously off this: the NPC is pulled off the spatial grid and
        // ActorDespawned is published — from every other system's point of view (aggro scans, approach, loot,
        // client broadcasts) it is genuinely, fully gone. Its own scheduled Respawn() isn't due for ~607 more
        // ticks (NpcController.DefaultRespawnMs=20000ms / 33ms tick length), and HandleDeath never clears
        // ActiveBuffs (a separate, already-filed gap) — so arcane_mark just sits there, still "active."
        var result = await bundle.Combat.ApplyDamageAsync(attackerId: 999, characterId: dummy.Id, damage: 10000);
        Assert.True(result!.Value.isDead);
        Assert.Equal(0, dummy.Health.Hp);
        Assert.NotNull(bundle.Entities.GetNpc(dummy.Id)); // still resident in EntityRegistry — only Respawn() (not yet due) ever removes/resets it further

        // 6 more sweeps (~186 ticks) — nowhere near the ~607-tick respawn threshold, so the dummy is dead the
        // whole time. A controller whose entire job is simulating LIVE actors' buffs should not still be
        // decaying/ticking one that's this thoroughly gone.
        for (var i = 0; i < 6; i++) bundle.Loop.AdvanceTicks(31);

        // Expected: a dead, already-despawned NPC's buff shouldn't still be counting down at all — it should
        // simply be frozen (or irrelevant) until Respawn() actually resets/clears it.
        // Actual (today): arcane_mark fully ticks out its whole natural 6-tick lifetime and expires right on
        // schedule, exactly as if the dummy were still alive — BuffExpired fires (and GameEventBroadcaster.OnBuffExpired
        // broadcasts it to anyone still near the death position) for an NPC that's been dead and off the grid for
        // several seconds already, roughly 14+ seconds before it's even eligible to respawn. Confirmed by direct
        // reproduction: removing this Skip fails both assertions below (expired is non-null, stacks is 0).
        Assert.Null(expired);
        Assert.Equal(1, dummy.Battle.GetBuffStacks("arcane_mark"));
    }
}
