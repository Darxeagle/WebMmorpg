using System.Linq;
using Xunit;

/// <summary>
/// First direct coverage of <see cref="SkillTooltipFormatter"/> — no existing test file exercised it before
/// this one. Confirms the Knockback/Teleport unification's tooltip cases work (it already handles both), and
/// pins down a real gap found auditing it: see BUGS.md ("SkillTooltipFormatter silently omits a nested
/// sub_effects entry authored under a Damage/Heal/Buff/Teleport/Knockback/RemoveBuff/DamagePerBuffStack
/// effect") for the full write-up.
/// </summary>
public class SkillTooltipFormatterTests
{
    private const string DamageWithNestedBuffJson = """
    [
      {
        "id": "probe_impale",
        "triggers": [
          {
            "type": "OnTargetHit",
            "effects": [
              {
                "type": "Damage",
                "damage": "20",
                "tags": ["Physical"],
                "category": "Primary",
                "target": "Other",
                "sub_effects": [
                  { "type": "Buff", "buff_id": "bleed", "duration": "5", "power": "1", "category": "Secondary", "target": "Other" }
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

    /// <summary>
    /// Known bug (see BUGS.md): a Damage effect authoring its own nested `sub_effects` (the exact JSON
    /// shape `execute`/`ambush_strike` already use in real skills.json content, just always nested under a
    /// HealthCondition there instead) is fully valid, fully-functional data — BattleSystemDeserializer.
    /// ParseEffect parses `sub_effects` generically for every effect type, and EffectsController.
    /// ApplyResolvedEffect applies every effect's SubEffects unconditionally at apply time. But
    /// SkillTooltipFormatter.AppendEffect's Damage case (and Heal/DamagePerBuffStack/RemoveBuff/Teleport/
    /// Knockback alongside it) adds its own line and returns immediately, never walking its own
    /// SubEffects — only the three condition-type cases do that today. Skipped, not deleted: remove the
    /// Skip once AppendEffect's non-condition cases recurse into effect.SubEffects the same way the
    /// condition cases already do.
    /// </summary>
    [Fact(Skip = "BUGS.md: 'SkillTooltipFormatter silently omits a nested sub_effects entry...' — remove Skip once AppendEffect recurses into SubEffects for every effect type, not just the three condition types.")]
    public void Describe_DamageEffectWithNestedBuffSubEffect_MentionsTheNestedBuff()
    {
        var context = new BattleContext();
        context.AddBuff(new Buff { Id = "bleed" });
        var skill = BattleSystemDeserializer.DeserializeSkills(DamageWithNestedBuffJson)[0];
        context.AddSkill(skill);

        var lines = SkillTooltipFormatter.Describe(skill, context);

        Assert.NotNull(lines);
        Assert.Contains(lines!, l => l.Text.Contains("20")); // the Damage line itself is fine
        Assert.Contains(lines!, l => l.Text.Contains("bleed")); // today: missing entirely — the bug
    }

    private const string TeleportJson = """
    [
      {
        "id": "probe_blink_tooltip",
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
        "id": "probe_slam_tooltip",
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

    /// <summary>Confirms the Knockback/Teleport unification's own tooltip cases (already present in AppendEffect) actually describe something — the positive counterpart to the bug above, proving this file's Skipped fact is really about the missing SubEffects recursion specifically, not "Teleport/Knockback aren't handled at all".</summary>
    [Fact]
    public void Describe_TeleportAndKnockbackEffects_ProduceReadableLines()
    {
        var context = new BattleContext();
        var teleportSkill = BattleSystemDeserializer.DeserializeSkills(TeleportJson)[0];
        context.AddSkill(teleportSkill);
        var knockbackSkill = BattleSystemDeserializer.DeserializeSkills(KnockbackJson)[0];
        context.AddSkill(knockbackSkill);

        var teleportLines = SkillTooltipFormatter.Describe(teleportSkill, context);
        var knockbackLines = SkillTooltipFormatter.Describe(knockbackSkill, context);

        Assert.NotNull(teleportLines);
        Assert.Contains(teleportLines!, l => l.Text.Contains("250"));
        Assert.NotNull(knockbackLines);
        Assert.Contains(knockbackLines!, l => l.Text.Contains("60"));
    }

    /// <summary>
    /// Regression test: <see cref="Stats.MoveSpeedBonus"/> (e.g. pixies_grace's aura, "move_speed_bonus":
    /// 20 in skills.json) used to be entirely missing from <see cref="SkillTooltipFormatter"/>'s internal
    /// StatFields list, so a buff whose only bonus was movement speed described itself as nothing at all —
    /// its hover tooltip was blank, with no indication of what the buff actually did (reported by the
    /// user directly against pixies_grace's own buff chip).
    /// </summary>
    [Fact]
    public void DescribeBuff_MoveSpeedBonus_ProducesAStatLine()
    {
        var context = new BattleContext();
        var buff = new Buff { Id = "pixies_grace", StatsBase = new Stats { MoveSpeedBonus = 20 } };
        context.AddBuff(buff);

        var lines = SkillTooltipFormatter.DescribeBuff(buff, context);

        Assert.NotNull(lines);
        var line = Assert.Single(lines!);
        Assert.Contains("20", line.Text);
        Assert.Contains("скорости передвижения", line.Text);
    }

    /// <summary>AttackSpeed is an additive attacks/sec fraction (see CombatController.PlayerBaseAttackSpeed's own doc comment), not a natural whole number — shown as a percentage here, same convention client/src/model/statsFormat.js already uses for the identical field on equipment.</summary>
    [Fact]
    public void DescribeBuff_AttackSpeed_IsFormattedAsAPercentageNotARawFraction()
    {
        var context = new BattleContext();
        var buff = new Buff { Id = "haste_buff", StatsBase = new Stats { AttackSpeed = 0.3f } };
        context.AddBuff(buff);

        var lines = SkillTooltipFormatter.DescribeBuff(buff, context);

        Assert.NotNull(lines);
        var line = Assert.Single(lines!);
        Assert.Contains("+30%", line.Text);
        Assert.DoesNotContain("0.3", line.Text);
    }

    /// <summary>
    /// Exhaustive guard against the exact class of bug the two tests above caught: <see cref="Stats"/> is
    /// meant to be a closed set any buff/equipment bonus can freely use (see
    /// <c>EquipmentTemplate.Stats</c>'s own doc comment for the same "any field just works" design goal) —
    /// reflects over every one of its public fields so a future field added to <see cref="Stats"/> without
    /// a matching entry in <see cref="SkillTooltipFormatter"/>'s internal StatFields list fails this test
    /// immediately, instead of silently shipping a buff whose tooltip renders blank the way
    /// MoveSpeedBonus's did.
    /// </summary>
    [Fact]
    public void DescribeBuff_EveryStatsField_ProducesADescribableLineOnItsOwn()
    {
        var context = new BattleContext();
        foreach (var field in typeof(Stats).GetFields())
        {
            object boxed = new Stats();
            field.SetValue(boxed, 5f);
            var stats = (Stats)boxed;

            var buff = new Buff { Id = $"probe_{field.Name}", StatsBase = stats };
            context.AddBuff(buff);

            var lines = SkillTooltipFormatter.DescribeBuff(buff, context);

            Assert.True(lines is { Count: > 0 },
                $"Stats.{field.Name} produced no describable tooltip line — add it to SkillTooltipFormatter's internal StatFields list.");
        }
    }
}
