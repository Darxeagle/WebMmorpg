using Xunit;

/// <summary>
/// Ports SkillSystem.md's "Execute" example (#4): bonus damage if the target is already below 30% HP.
/// HealthCondition is a transparent gate — met promotes its sub_effects into the effect list at solve
/// time (before this cast's own damage has landed), not-met removes them — so this exercises the
/// promote-vs-drop resolution model without needing any RNG.
/// </summary>
public class BattleSystemExecuteTests
{
    private const string ExecuteJson = """
    [
      {
        "id": "execute",
        "triggers": [
          {
            "type": "OnTargetHit",
            "effects": [
              { "type": "Damage", "damage": "50 + 30 AD", "tags": ["Physical"], "category": "Primary", "target": "Other" },
              {
                "type": "HealthCondition",
                "health_percent": 0.3,
                "less_than": true,
                "category": "Secondary",
                "target": "Other",
                "sub_effects": [
                  { "type": "Damage", "damage": "200 + 80 AD", "tags": ["Physical"], "category": "Primary", "target": "Other" }
                ]
              }
            ]
          }
        ],
        "subjects": [],
        "required_buffs": []
      }
    ]
    """;

    private static (FighterModel Attacker, FighterModel Defender, BattleContext Context, Skill Execute) Setup()
    {
        var context = new BattleContext();
        var execute = BattleSystemDeserializer.DeserializeSkills(ExecuteJson)[0];
        context.AddSkill(execute);

        var attacker = new FighterModel(new Stats { Health = 100, AttackDamage = 100 }, new List<Skill> { execute });
        var defender = new FighterModel(new Stats { Health = 1000 });
        attacker.SetTarget(defender);
        defender.SetTarget(attacker);

        return (attacker, defender, context, execute);
    }

    [Fact]
    public void TargetAboveThreshold_OnlyBaseDamageApplies()
    {
        var (attacker, defender, context, execute) = Setup(); // defender at 100% HP

        attacker.UseSkill(execute, context);

        Assert.Equal(1000f - 80f, defender.CurrentHp); // 50 + 30*AD/100=80, bonus never promoted
    }

    [Fact]
    public void TargetBelowThreshold_BonusDamageAlsoApplies()
    {
        var (attacker, defender, context, execute) = Setup();
        defender.ApplyEffectSingle(new DamageEffect { Type = EffectType.Damage, Damage = new StatValue(750) }, 1f, context);
        Assert.Equal(250f, defender.CurrentHp); // 25% of 1000 -> below the 30% threshold

        attacker.UseSkill(execute, context);

        // Condition is evaluated against HP as it stood before this cast's own damage lands (250, not
        // 250-80): base (80) + bonus (200 + 80*AD/100=280) = 360 against 250 remaining HP, clamped at 0.
        Assert.Equal(0f, defender.CurrentHp);
    }
}
