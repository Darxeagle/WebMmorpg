using Xunit;

/// <summary>
/// Ports SkillSystem.md's "Quick Strike" (#2, combo generator) and "Combo Finisher" (#3) examples.
/// Exercises a skill firing both OnCast (self-buff) and OnTargetHit (damage) triggers in one UseSkill
/// call, BuffCondition gating (met and not-met), DamagePerBuffStack scaling off the caster's own stack
/// count, and RemoveBuff fully clearing a buff via "stacks_to_remove": "999". Fully deterministic — no
/// ChanceCondition involved, so no seeded Random needed.
/// </summary>
public class BattleSystemComboPointTests
{
    private const string SkillsJson = """
    [
      {
        "id": "quick_strike",
        "triggers": [
          {
            "type": "OnCast",
            "effects": [
              { "type": "Buff", "buff_id": "combo_point", "stacks": "1", "duration": "10", "power": "1", "category": "Secondary", "target": "Self" }
            ]
          },
          {
            "type": "OnTargetHit",
            "effects": [
              { "type": "Damage", "damage": "30 + 20 AP", "tags": ["Physical"], "category": "Primary", "target": "Other" }
            ]
          }
        ],
        "subjects": [],
        "required_buffs": [
          { "id": "combo_point", "is_unique": true, "stacks_max": 5, "stats_base": {}, "stats_per_stack": {}, "triggers": [], "subjects": [] }
        ]
      },
      {
        "id": "combo_finisher",
        "triggers": [
          {
            "type": "OnTargetHit",
            "effects": [
              {
                "type": "BuffCondition",
                "buff_id": "combo_point",
                "buff_owner": "Self",
                "required_stacks": 1,
                "category": "Primary",
                "target": "Other",
                "sub_effects": [
                  { "type": "DamagePerBuffStack", "buff_id": "combo_point", "buff_owner": "Self", "damage": "50 + 30 AD", "tags": ["Physical"], "category": "Primary", "target": "Other" },
                  { "type": "RemoveBuff", "buff_id": "combo_point", "buff_owner": "Self", "stacks_to_remove": "999", "category": "Secondary", "target": "Self" }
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

    private static (FighterModel Attacker, FighterModel Defender, BattleContext Context, Skill QuickStrike, Skill ComboFinisher) Setup()
    {
        var context = new BattleContext();
        var skills = BattleSystemDeserializer.DeserializeSkills(SkillsJson);
        var quickStrike = skills[0];
        var comboFinisher = skills[1];
        context.AddSkill(quickStrike);
        context.AddSkill(comboFinisher);

        var attacker = new FighterModel(new Stats { Health = 100, AttackDamage = 100, AbilityPower = 100 }, new List<Skill> { quickStrike, comboFinisher });
        var defender = new FighterModel(new Stats { Health = 10000 });
        attacker.SetTarget(defender);
        defender.SetTarget(attacker);

        return (attacker, defender, context, quickStrike, comboFinisher);
    }

    [Fact]
    public void ComboFinisher_ConsumesStacksBuiltByQuickStrike_ForScaledDamage()
    {
        var (attacker, defender, context, quickStrike, comboFinisher) = Setup();

        for (var i = 0; i < 3; i++) attacker.UseSkill(quickStrike, context); // OnCast + OnTargetHit each time

        Assert.Equal(3, attacker.GetBuffStacks("combo_point"));
        Assert.Equal(10000f - 150f, defender.CurrentHp); // 3 * (30 + 20*AP/100 = 50)

        attacker.UseSkill(comboFinisher, context);

        Assert.Equal(10000f - 150f - 240f, defender.CurrentHp); // (50 + 30*AD/100=80) * 3 stacks = 240
        Assert.Equal(0, attacker.GetBuffStacks("combo_point")); // stacks_to_remove: "999" fully cleared it
    }

    [Fact]
    public void ComboFinisher_WithNoComboPoints_BuffConditionBlocksTheWholeSubtree()
    {
        var (attacker, defender, context, _, comboFinisher) = Setup();

        attacker.UseSkill(comboFinisher, context);

        Assert.Equal(10000f, defender.CurrentHp); // condition not met -> DamagePerBuffStack never applied
        Assert.Equal(0, attacker.GetBuffStacks("combo_point"));
    }
}
