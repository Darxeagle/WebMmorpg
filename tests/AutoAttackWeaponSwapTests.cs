using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// BUG repro: alternating equipped-weapon type (melee ↔ ranged) between auto-attack hits bypasses the
/// weapon's own recovery-gap cooldown entirely, instead of queuing the re-engage until it clears the way
/// <see cref="SwingCombatTests.ManualMove_DuringTheRecoveryGap_CancelsThePendingRepeat_AndCooldownGatesReEngage"/>
/// already proves a same-weapon re-engage correctly does. See BUGS.md ("Alternating equipped-weapon type
/// between auto-attack hits bypasses the swing-recovery cooldown entirely").
/// </summary>
public class AutoAttackWeaponSwapTests
{
    private static readonly NpcTemplate Dummy = new(
        TemplateId: 902, Name: "WeaponSwapDummy",
        Stats: new Stats { Health = 100000, AttackDamage = 0 }); // never fights back / never dies — isolates the player's own cast cadence

    private const int ShortSword = 2; // melee, AttackSpeedBonus 0 -> auto_attack_melee, ~19-tick windup / ~19-tick recovery (38-tick full cycle) @ 33ms/tick
    private const int WoodenBow = 7; // ranged, AttackSpeedBonus -0.18 -> auto_attack_ranged, ~25-tick windup / ~25-tick recovery (49-tick full cycle)

    [Fact(Skip = "BUG: SkillsController cooldown is keyed per-SkillId (auto_attack_melee/auto_attack_ranged are separate keys) — re-issuing AttackStart with the OTHER weapon type equipped cancels the in-flight/recovering cast and starts the new one against a cooldown key with no history at all, instead of being queued the way a same-weapon re-engage correctly is. See BUGS.md.")]
    public async Task AlternatingWeaponType_RightAfterEachHit_LandsHitsFasterThanEitherWeaponsOwnFullCycleAllows()
    {
        using var bundle = TestServices.Build(); // default CombatConfig; auto_attack_melee/ranged rows are 400ms/400ms (1:1 ratio)
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0)); // same spot — always in range regardless of weapon
        var player = bundle.Entities.GetPlayer(1);

        await bundle.Inventory.GiveItemAsync(1, templateId: ShortSword, count: 1);
        await bundle.Inventory.GiveItemAsync(1, templateId: WoodenBow, count: 1);
        var items = bundle.Inventory.GetItems(1);
        var sword = items.First(i => i.TemplateId == ShortSword);
        var bow = items.First(i => i.TemplateId == WoodenBow);

        var resolvedTicks = new List<long>();
        long tick = 0;
        bundle.Events.Subscribe<CastResolved>(e => { if (e.Caster.Id == player.Id) resolvedTicks.Add(tick); });
        void AdvanceUntilNextResolve(int maxTicks)
        {
            var before = resolvedTicks.Count;
            for (var t = 0; t < maxTicks && resolvedTicks.Count == before; t++) { bundle.Loop.AdvanceTicks(1); tick++; }
        }

        await bundle.Inventory.EquipItemAsync(1, sword.Id);
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id); // melee auto-attack #1 starts

        // Hit #1 (melee): lands once its own ~26-tick windup elapses.
        AdvanceUntilNextResolve(60);
        Assert.Single(resolvedTicks);

        // Immediately swap to the bow and re-engage the SAME target, right in the middle of the sword's
        // own recovery gap — its combined cast+recovery cooldown reservation doesn't clear for ~38 ticks
        // total from cast-start, so a LEGITIMATE re-engage this early should be queued, not fire instantly
        // (see the sibling same-weapon test this class's own doc comment references).
        await bundle.Inventory.EquipItemAsync(1, bow.Id);
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        AdvanceUntilNextResolve(60);
        Assert.Equal(2, resolvedTicks.Count);

        // Immediately swap back to the sword and re-engage again, same pattern.
        await bundle.Inventory.EquipItemAsync(1, sword.Id);
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        AdvanceUntilNextResolve(60);
        Assert.Equal(3, resolvedTicks.Count);

        var gapToHit2 = resolvedTicks[1] - resolvedTicks[0];
        var gapToHit3 = resolvedTicks[2] - resolvedTicks[1];

        // The FASTEST any legitimate weapon in this test can repeat is the sword's own ~38-tick full
        // cycle (windup+recovery) — see SwingCombatTests.Attack_HitsOnceWhenTheCastResolves_ThenNoSecondHitUntilTheNextCycleCompletes.
        // Both alternation gaps land well under that floor, because each swap pays only the NEW weapon's
        // own windup and none of the OLD weapon's still-outstanding recovery.
        Assert.True(gapToHit2 < 38, $"expected the sword->bow swap to be gated by the sword's own ~38-tick recovery; landed only {gapToHit2} ticks after hit #1");
        Assert.True(gapToHit3 < 49, $"expected the bow->sword swap to be gated by the bow's own ~49-tick recovery; landed only {gapToHit3} ticks after hit #2");
    }
}
