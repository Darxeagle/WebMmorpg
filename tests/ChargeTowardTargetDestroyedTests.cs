using System.Threading.Tasks;
using Xunit;

/// <summary>
/// See BUGS.md ("IActor.Destroyed/IEntity.Destroyed is checked in ~20 places as the 'this actor is gone'
/// signal but is never actually set to true anywhere in the codebase") for the full write-up — that entry's
/// own text names <see cref="MovementController"/>'s homing-charge continuation
/// (<see cref="MovementController.ChargeTowardTarget"/>/<see cref="MovementController"/>'s private
/// <c>ChargeHop</c>, around <c>MovementController.cs:415-416</c>) as "likely-affected but not individually
/// confirmed." This confirms it: <c>ChargeHop</c>'s own per-hop dead-target guard
/// (<c>c.Target.Destroyed || c.Target.IsDead()</c>) is meant to fizzle a homing charge the instant its
/// target is genuinely gone, but a disconnected-but-still-referenced target's <c>Destroyed</c> never becomes
/// true, so the charge keeps homing toward (and successfully "arrives at") the target's last known, now-
/// frozen position — a real, reproducible consequence distinct from the already-filed
/// <see cref="HazardController"/> case (a periodic task that never stops vs. a single in-flight action whose
/// own terminal validity check is fooled).
/// </summary>
public class ChargeTowardTargetDestroyedTests
{
    private static readonly NpcTemplate ChargingCasterDummy = new(
        TemplateId: 952, Name: "ChargeTowardTargetCasterDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    [Fact(Skip = "BUGS.md: 'IActor.Destroyed is never actually set to true anywhere' — remove Skip once a real disconnect (EntityRegistry.RemovePlayer / PlayerController.RemoveActor) marks the removed actor Destroyed.")]
    public async Task ChargeTowardTarget_TargetDisconnectsMidCharge_ShouldFizzle_ButActuallyStillArrives()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var caster = bundle.Npcs.Spawn(ChargingCasterDummy, new Position(400, 600, 0)); // 300 units south of the player

        var arrived = false;
        var fizzled = false;
        bundle.MovementCtl.ChargeTowardTarget(caster, player, speed: 500, standoff: 50, maxTravel: 300,
            onArrived: _ => arrived = true,
            onFizzle: () => fizzled = true);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(50, 33)); // well short of hop 1's own ~150ms travel time — genuinely mid-flight
        Assert.True(caster.Movement.IsMoving);
        Assert.False(arrived);
        Assert.False(fizzled);

        // Simulate a real disconnect mid-charge — exactly what EntityRegistry.RemovePlayer (called from
        // PlayerController.RemoveActor on logout/character-switch) does: the target is fully evicted from
        // the registry/spatial grid, but ChargeHop only ever holds the original IActor reference captured
        // when the charge started, and only re-checks liveness via c.Target.Destroyed || c.Target.IsDead()
        // on every subsequent hop.
        bundle.Entities.RemovePlayer(player.Id);
        Assert.Null(bundle.Entities.GetPlayer(player.Id)); // confirms they're genuinely gone from the registry

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33)); // comfortably past every remaining hop (total travel needed: 250 units at 500u/s, well under maxTravel's 300-unit cap)

        // Expected (once fixed): the very next hop after the disconnect should have noticed the target is
        // genuinely gone and fizzled instead of continuing to home in on it.
        Assert.True(fizzled, "expected the charge to fizzle once its target genuinely disconnected mid-flight");
        // Actual (bug): the charge keeps homing toward the disconnected player's frozen last-known position
        // and "arrives" anyway — c.Target.Destroyed never becomes true for a removed-but-still-referenced actor.
        Assert.False(arrived);
    }
}
