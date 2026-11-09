using Xunit;

/// <summary>
/// Ports SkillSystem.md's "Bloodthirst" example (#6): a passive skill with empty triggers, relying
/// entirely on an OnGlobalTargetHit Subject whose AddSubEffect modifier injects a fresh
/// ChanceCondition-&gt;Buff sub-tree onto another skill's Damage effect at solve time. Also exercises
/// non-unique ("is_unique": false) buff stacking as separate ActiveBuff instances rather than one
/// refreshed entry (contrast with BattleSystemFieryBladeTests' unique-stacking case), each ticking its
/// own DoT independently.
/// </summary>
public class BattleSystemBloodthirstTests
{
    private const string SkillsJson = """
    [
      {
        "id": "basic_strike",
        "triggers": [
          {
            "type": "OnTargetHit",
            "effects": [
              { "type": "Damage", "damage": "80", "tags": ["Physical"], "category": "Primary", "target": "Other" }
            ]
          }
        ],
        "subjects": [],
        "required_buffs": []
      },
      {
        "id": "bloodthirst",
        "triggers": [],
        "subjects": [
          {
            "type": "OnGlobalTargetHit",
            "target_category": "Primary",
            "target_effect_types": ["Damage"],
            "target_effect_tags": ["Physical"],
            "modifiers": [
              {
                "type": "AddSubEffect",
                "sub_effect": {
                  "type": "ChanceCondition",
                  "chance": "0.25",
                  "category": "Secondary",
                  "target": "Other",
                  "sub_effects": [
                    { "type": "Buff", "buff_id": "bleeding", "stacks": "1", "duration": "4", "power": "1", "tags": ["Physical", "Bleeding"], "category": "Secondary", "target": "Other" }
                  ]
                }
              }
            ]
          }
        ],
        "required_buffs": [
          {
            "id": "bleeding",
            "is_unique": false,
            "stacks_max": 5,
            "stats_base": { "defence_rating": -5 },
            "stats_per_stack": {},
            "triggers": [
              {
                "type": "OnTick",
                "effects": [
                  { "type": "Damage", "damage": "10 + 3 AD", "category": "BuffPrimary", "target": "Self", "tags": ["Physical", "Bleeding"] }
                ]
              }
            ],
            "subjects": []
          }
        ]
      }
    ]
    """;

    private static (FighterModel Attacker, FighterModel Defender, BattleContext Context, Skill BasicStrike) Setup(Random random)
    {
        var context = new BattleContext();
        var skills = BattleSystemDeserializer.DeserializeSkills(SkillsJson);
        var basicStrike = skills[0];
        var bloodthirst = skills[1];
        context.AddSkill(basicStrike);
        context.AddSkill(bloodthirst);

        var attacker = new FighterModel(new Stats { Health = 100, AttackDamage = 100 }, new List<Skill> { basicStrike, bloodthirst }, random);
        var defender = new FighterModel(new Stats { Health = 1000 }, random: random);
        attacker.SetTarget(defender);
        defender.SetTarget(attacker);

        return (attacker, defender, context, basicStrike);
    }

    [Fact]
    public void PassiveHits_ApplyBleedingAsSeparateNonUniqueInstances_EachTickingIndependently()
    {
        var (attacker, defender, context, basicStrike) = Setup(new FixedRandom(0.1)); // 0.1 <= chance 0.25 -> always procs

        attacker.UseSkill(basicStrike, context);
        Assert.Single(defender.ActiveBuffs["bleeding"]);

        attacker.UseSkill(basicStrike, context); // non-unique -> a second, independent instance, not a refresh
        Assert.Equal(2, defender.ActiveBuffs["bleeding"].Count);
        // bleeding's stats_base (defence_rating -5) lowered defender's DefenceRating after cast 1, which
        // raises attacker's GetDamageRating for cast 2: (0/100+1)/(-5/100+1) = 1.0526... -> floor(80*that)=84.
        Assert.Equal(1000f - 80f - 84f, defender.CurrentHp);

        defender.Step(1f, context); // both instances' OnTick fires once (default 1s cadence)
        Assert.Equal(1000f - 80f - 84f - 26f, defender.CurrentHp); // 2 instances * floor((10 + 3*AD/100=13) * instance power)
    }

    [Fact]
    public void PassiveMisses_NoBleedingApplied()
    {
        var (attacker, defender, context, basicStrike) = Setup(new FixedRandom(0.9)); // 0.9 > chance 0.25 -> never procs

        attacker.UseSkill(basicStrike, context);

        Assert.Equal(1000f - 80f, defender.CurrentHp);
        Assert.False(defender.ActiveBuffs.ContainsKey("bleeding"));
    }
}
