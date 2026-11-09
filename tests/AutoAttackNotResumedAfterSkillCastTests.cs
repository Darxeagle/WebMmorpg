using System.Collections.Generic;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// BUG repro: weaving a real skill cast (a hotbar ability) into an ongoing player auto-attack permanently
/// stops the auto-attack loop against that target — nothing ever resumes it, unlike the analogous "weave a
/// special skill between auto-attacks" case an NPC's own <see cref="AttackBehavior.AttemptSkill"/> already
/// handles correctly for the monster side (its own periodic re-attempt "tops off" auto-attack again once
/// <see cref="SkillsController.HasActiveCast"/> goes false). See BUGS.md ("A player's auto-attack never
/// resumes on its own after a hotbar skill is woven into the same fight").
/// </summary>
public class AutoAttackNotResumedAfterSkillCastTests
{
    private const int HeroicStrike = 1; // CastTimeMs 0, melee, SingleTarget — instant, no approach needed from (400,300)

    private static readonly NpcTemplate Dummy = new(
        TemplateId: 904, Name: "AutoAttackResumeDummy",
        Stats: new Stats { Health = 100000, AttackDamage = 0 }); // never fights back / never dies — isolates the player's own cast cadence

    [Fact(Skip = "BUG: SkillsController.StartCast's own Cancel(caster) discards the auto-attack's _pendingAutoAttackRepeat with no memory that auto-attack was active — nothing re-issues auto_attack_melee/ranged once the interrupting skill resolves, unlike CastShape.AutoAttack's own self-perpetuating repeat or AttackBehavior.AttemptSkill's NPC-side 'top off auto-attack' check. See BUGS.md.")]
    public async Task WeavingAnInstantSkill_MidAutoAttack_PermanentlyStopsAutoAttack_InsteadOfResumingAfterward()
    {
        using var bundle = TestServices.Build(); // default CombatConfig: WindupMs=400, RecoveryMs=400 (1:1 ratio) -> ~26-tick full cycle @33ms/tick unarmed... actually PlayerBaseAttackSpeed governs, see SwingCombatTests for the exact figure
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0)); // same spot — always in range, no approach for either cast
        var player = bundle.Entities.GetPlayer(1);

        var resolved = new List<string>();
        bundle.Events.Subscribe<CastResolved>(e => { if (e.Caster.Id == player.Id) resolved.Add(e.CastTemplate.SkillId); });

        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id); // starts the auto-attack loop, one-shot client intent per _setTarget's own doc comment
        bundle.Loop.AdvanceTicks(60); // comfortably past the unarmed weapon's own windup — first auto-attack hit lands
        Assert.Contains("auto_attack_melee", resolved);
        var autoAttackHitsBeforeWeave = resolved.FindAll(s => s == "auto_attack_melee").Count;

        // Weave in an instant hotbar ability against the SAME target — exactly what WebSocketHandler's
        // CastSkillStart handler does for a real player: CancelAttack (only cancels the auto-attack loop,
        // per CombatService.CancelAttack's own IsAutoAttacking guard) then SkillsController.StartCast, whose
        // own unconditional Cancel(caster) tears down the auto-attack intent regardless.
        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Contains("heroic_strike", resolved); // instant cast, already resolved

        // Advance several full auto-attack cycles' worth of ticks with no further client input — a real
        // player expects their basic attack to keep going against the same target after weaving in one
        // ability, the same way an NPC's own AttackBehavior tops its auto-attack back off after its own
        // periodic special-skill attempt resolves.
        bundle.Loop.AdvanceTicks(300);

        var autoAttackHitsAfterWeave = resolved.FindAll(s => s == "auto_attack_melee").Count;
        Assert.True(autoAttackHitsAfterWeave > autoAttackHitsBeforeWeave,
            $"expected auto-attack to keep landing against {dummy.Id} after weaving in heroic_strike; " +
            $"before={autoAttackHitsBeforeWeave} after={autoAttackHitsAfterWeave}, full resolved order: {string.Join(", ", resolved)}");
    }
}
