using System.Collections.Generic;
using Xunit;

/// <summary>
/// Covers a gap the Knockback/Teleport unification (see <see cref="EffectsController"/>'s own doc comment)
/// left in the shared BattleSystem library itself: <see cref="EffectsSolver.SolveEffects"/> was updated with
/// a case for both new effect types (resolves <see cref="TeleportEffect.MaxDistance"/>/<see cref="KnockbackEffect.Distance"/>'s
/// StatValue formula, same as every other effect), but <see cref="UnitModel.ApplyEffectSingle"/> — the
/// generic APPLY step <see cref="FighterModel.ApplyEffects"/> (the plain-library analog of
/// <see cref="EffectsController.ApplyResolvedEffect"/>, used directly by every other <c>BattleSystem*Tests.cs</c>
/// file in this suite, e.g. <see cref="BattleSystemExecuteTests"/>) unconditionally calls for every effect —
/// never got a matching case. <c>ApplyEffectSingle</c>'s own <c>default</c> branch treats an effect type it
/// doesn't recognize as "a real bug worth failing loudly on" (see that method's own doc comment), so any
/// plain-library skill cast against one of today's actual authored skills carrying one of these two effects
/// (<c>blink</c>/<c>charge</c>/<c>gore_charge</c>/<c>brutal_slam</c> — see skills.json) throws
/// <see cref="System.NotSupportedException"/> instead of applying. The live game server never hits this
/// (<see cref="EffectsController.ApplyResolvedEffect"/> intercepts both types before ever calling
/// <c>Battle.ApplyEffectSingle</c>), but the bare <see cref="FighterModel"/> path every other test in this
/// file's own sibling suite exercises does. See BUGS.md ("FighterModel.UseSkill crashes on a Teleport/
/// Knockback-carrying skill") for the full write-up. Both facts below are Skipped (known, filed, not yet
/// fixed) — remove the Skip once <c>shared/BattleSystem</c> actually handles these two types at apply time.
/// </summary>
public class BattleSystemTeleportKnockbackTests
{
    private const string KnownBug = "BUGS.md: 'FighterModel.UseSkill crashes on a Teleport/Knockback-carrying skill' — remove Skip once UnitModel.ApplyEffectSingle/FighterModel.ApplyEffects handle TeleportEffect/KnockbackEffect.";

    private const string TeleportJson = """
    [
      {
        "id": "probe_blink",
        "triggers": [
          {
            "type": "OnCast",
            "effects": [
              { "type": "Teleport", "max_distance": "250", "category": "Primary", "target": "Self" }
            ]
          }
        ],
        "subjects": [],
        "required_buffs": []
      }
    ]
    """;

    private const string KnockbackJson = """
    [
      {
        "id": "probe_slam",
        "triggers": [
          {
            "type": "OnTargetHit",
            "effects": [
              { "type": "Damage", "damage": "10", "tags": ["Physical"], "category": "Primary", "target": "Other" },
              { "type": "Knockback", "distance": "60", "category": "Secondary", "target": "Other" }
            ]
          }
        ],
        "subjects": [],
        "required_buffs": []
      }
    ]
    """;

    [Fact(Skip = KnownBug)]
    public void UseSkill_WithTeleportEffect_AppliesWithoutThrowing()
    {
        var context = new BattleContext();
        var skill = BattleSystemDeserializer.DeserializeSkills(TeleportJson)[0];
        context.AddSkill(skill);

        var attacker = new FighterModel(new Stats { Health = 100 }, new List<Skill> { skill });
        var defender = new FighterModel(new Stats { Health = 100 });
        attacker.SetTarget(defender);

        // Today: throws NotSupportedException("Unhandled effect type at apply time: TeleportEffect") from
        // UnitModel.ApplyEffectSingle's default case, via FighterModel.ApplyEffects. A plain library
        // UnitModel has no Position to move, so "applies without throwing" here really means: the effect
        // is either a recognized (if inert) no-op at this layer, or FighterModel.ApplyEffects skips it the
        // same way EffectsController.ApplyResolvedEffect does — either fix makes this stop throwing.
        attacker.UseSkill(skill, context);
    }

    [Fact(Skip = KnownBug)]
    public void UseSkill_WithKnockbackEffect_AppliesWithoutThrowing()
    {
        var context = new BattleContext();
        var skill = BattleSystemDeserializer.DeserializeSkills(KnockbackJson)[0];
        context.AddSkill(skill);

        var attacker = new FighterModel(new Stats { Health = 100, AttackDamage = 0 }, new List<Skill> { skill });
        var defender = new FighterModel(new Stats { Health = 100 });
        attacker.SetTarget(defender);
        defender.SetTarget(attacker);

        // Today: throws the same NotSupportedException as the Teleport case above, for KnockbackEffect —
        // the Damage effect right before it in this same trigger DOES apply correctly (proving the crash is
        // specific to the unhandled effect type, not the skill/trigger plumbing around it).
        attacker.UseSkill(skill, context);
        Assert.Equal(90f, defender.CurrentHp); // the Damage effect landed; only the Knockback after it should ever have been the problem
    }
}
