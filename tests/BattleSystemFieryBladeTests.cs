using Xunit;

/// <summary>
/// Ports SkillSystem.md's "Fiery Blade" example (#1): a Physical+Fire hit with a chance to apply a
/// stacking burning DoT. Exercises StatValue AD/AP scaling, a seeded-RNG ChanceCondition, unique buff
/// stacking up to stacks_max, and — the core new behavior for this port — OnTick firing on a real-seconds
/// cadence and RemainingDurationSeconds expiring correctly across multiple sub-1-second Step() calls,
/// instead of the source's one-tick-per-turn model.
/// </summary>
public class BattleSystemFieryBladeTests
{
    private const string FieryBladeJson = """
    [
      {
        "id": "fiery_blade",
        "triggers": [
          {
            "type": "OnTargetHit",
            "effects": [
              {
                "type": "Damage",
                "damage": "100 + 50 AD + 20 AP",
                "tags": ["Physical", "Fire"],
                "category": "Primary",
                "target": "Other"
              },
              {
                "type": "ChanceCondition",
                "chance": "0.3 + 0.1 AP",
                "category": "Secondary",
                "target": "Other",
                "sub_effects": [
                  {
                    "type": "Buff",
                    "buff_id": "burning_dot",
                    "stacks": "1",
                    "duration": "3",
                    "power": "1",
                    "tags": ["Fire"],
                    "category": "Secondary",
                    "target": "Other"
                  }
                ]
              }
            ]
          }
        ],
        "subjects": [],
        "required_buffs": [
          {
            "id": "burning_dot",
            "is_unique": true,
            "stacks_max": 3,
            "stats_base":      { "attack_damage": -5, "defence_rating": -10 },
            "stats_per_stack": { "defence_rating": -5 },
            "triggers": [
              {
                "type": "OnTick",
                "effects": [
                  {
                    "type": "Damage",
                    "damage": "15 + 5 AD",
                    "category": "BuffPrimary",
                    "target": "Self",
                    "tags": ["Fire"]
                  }
                ]
              }
            ],
            "subjects": []
          }
        ]
      }
    ]
    """;

    private static (FighterModel Attacker, FighterModel Defender, BattleContext Context, Skill FieryBlade) Setup(Random random)
    {
        var context = new BattleContext();
        var fieryBlade = BattleSystemDeserializer.DeserializeSkills(FieryBladeJson)[0];
        context.AddSkill(fieryBlade);

        var attacker = new FighterModel(new Stats { Health = 100, AttackDamage = 100, AbilityPower = 100 }, new List<Skill> { fieryBlade }, random);
        var defender = new FighterModel(new Stats { Health = 1000 }, random: random);
        attacker.SetTarget(defender);
        defender.SetTarget(attacker);

        return (attacker, defender, context, fieryBlade);
    }

    [Fact]
    public void Damage_ScalesWithAttackDamageAndAbilityPower_AndBurningDotTicksOverRealSeconds()
    {
        var (attacker, defender, context, fieryBlade) = Setup(new FixedRandom(0.1)); // 0.1 <= chance 0.4 -> hits

        attacker.UseSkill(fieryBlade, context);

        Assert.Equal(1000f - 170f, defender.CurrentHp); // 100 + 50*AD/100 + 20*AP/100 = 100+50+20=170
        Assert.Equal(1, defender.GetBuffStacks("burning_dot"));

        // Two half-second Steps should equal exactly one 1-second tick, not zero and not two.
        for (var i = 0; i < 4; i++) defender.Step(0.5f, context); // 2.0s elapsed -> 2 ticks (at 1.0s, 2.0s)
        Assert.Equal(1000f - 170f - 40f, defender.CurrentHp); // 2 ticks * (15 + 5*AD/100=20)
        Assert.Equal(1, defender.GetBuffStacks("burning_dot")); // remaining duration 1.0s -> still active

        defender.Step(0.5f, context); // 2.5s elapsed -> no new tick yet, remaining 0.5s
        Assert.Equal(1000f - 170f - 40f, defender.CurrentHp);
        Assert.Equal(1, defender.GetBuffStacks("burning_dot"));

        defender.Step(0.5f, context); // 3.0s elapsed -> 3rd tick fires, then duration hits 0 and expires
        Assert.Equal(1000f - 170f - 60f, defender.CurrentHp);
        Assert.Equal(0, defender.GetBuffStacks("burning_dot"));
    }

    [Fact]
    public void ChanceCondition_Miss_DoesNotApplyBurningDot()
    {
        var (attacker, defender, context, fieryBlade) = Setup(new FixedRandom(0.9)); // 0.9 > chance 0.4 -> misses

        attacker.UseSkill(fieryBlade, context);

        Assert.Equal(1000f - 170f, defender.CurrentHp); // base damage still applies
        Assert.Equal(0, defender.GetBuffStacks("burning_dot"));
    }

    [Fact]
    public void UniqueBuff_StacksUpToMax_ThenCapsWithoutExceeding()
    {
        var (attacker, defender, context, fieryBlade) = Setup(new FixedRandom(0.1)); // always hits

        for (var i = 0; i < 4; i++) attacker.UseSkill(fieryBlade, context);

        Assert.Equal(3, defender.GetBuffStacks("burning_dot")); // capped at stacks_max=3, 4th cast added nothing
        Assert.Single(defender.ActiveBuffs["burning_dot"]); // still one instance (unique), not four separate ones
        Assert.Equal(-10f + -5f * 3, defender.Stats.DefenceRating); // stats_base + stats_per_stack * stacks
    }
}
