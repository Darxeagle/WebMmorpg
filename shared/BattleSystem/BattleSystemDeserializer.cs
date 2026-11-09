using System.Text.Json;

/// <summary>
/// Ports BattleSystemJS's Deserializer.ts field-by-field: manual snake_case JSON parsing (matching the
/// source's own "no library, hand-written mapping" approach, per BattleSystemJS/CLAUDE.md), not a
/// System.Text.Json attribute/converter pipeline. Per-effect-type default quirks are preserved exactly —
/// e.g. BuffCondition's buff_owner defaults to "Self" but DamagePerBuffStack's defaults to "Other".
/// </summary>
public static class BattleSystemDeserializer
{
    public static List<Skill> DeserializeSkills(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var result = new List<Skill>();
        foreach (var element in doc.RootElement.EnumerateArray())
            result.Add(ParseSkill(element));
        return result;
    }

    public static List<Buff> DeserializeBuffs(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var result = new List<Buff>();
        foreach (var element in doc.RootElement.EnumerateArray())
            result.Add(ParseBuff(element));
        return result;
    }

    public static void LoadIntoContext(BattleContext context, string skillsJson, string buffsJson)
    {
        foreach (var buff in DeserializeBuffs(buffsJson)) context.AddBuff(buff);
        foreach (var skill in DeserializeSkills(skillsJson)) context.AddSkill(skill);
    }

    private static Skill ParseSkill(JsonElement j)
    {
        var skill = new Skill { Id = j.GetProperty("id").GetString()! };
        if (j.TryGetProperty("triggers", out var triggers))
            foreach (var t in triggers.EnumerateArray()) skill.Triggers.Add(ParseTrigger(t));
        if (j.TryGetProperty("subjects", out var subjects))
            foreach (var s in subjects.EnumerateArray()) skill.Subjects.Add(ParseSubject(s));
        if (j.TryGetProperty("required_buffs", out var requiredBuffs))
            foreach (var b in requiredBuffs.EnumerateArray()) skill.RequiredBuffs.Add(ParseBuff(b));
        return skill;
    }

    private static Buff ParseBuff(JsonElement j)
    {
        var buff = new Buff
        {
            Id = j.GetProperty("id").GetString()!,
            IsUnique = GetBool(j, "is_unique", true),
            StacksMax = GetInt(j, "stacks_max", 1),
            StatsBase = ParseStats(j, "stats_base"),
            StatsPerStack = ParseStats(j, "stats_per_stack"),
            TickIntervalSeconds = GetFloat(j, "tick_interval_seconds", 1f),
            // Previously only settable by hardcoding a Buff in BattleContext's constructor (root/fear/
            // charging/hazard_slow) — this is what lets a skill author its OWN uniquely-named
            // StatusEffectKind-tagged buff via required_buffs instead of sharing one of those engine
            // defaults, e.g. {"status_effect": "Root"}. Absent (null, the default) for every plain stat/DoT
            // buff like rallying_cry_buff — see StatusEffectKind's own doc comment.
            StatusEffect = j.TryGetProperty("status_effect", out var se) ? Enum.Parse<StatusEffectKind>(se.GetString()!) : null,
        };
        if (j.TryGetProperty("triggers", out var triggers))
            foreach (var t in triggers.EnumerateArray()) buff.Triggers.Add(ParseTrigger(t));
        if (j.TryGetProperty("subjects", out var subjects))
            foreach (var s in subjects.EnumerateArray()) buff.Subjects.Add(ParseSubject(s));
        return buff;
    }

    private static Stats ParseStats(JsonElement parent, string propertyName)
    {
        var stats = new Stats();
        if (!parent.TryGetProperty(propertyName, out var j)) return stats;
        stats.Health = GetFloat(j, "health", 0);
        stats.AttackDamage = GetFloat(j, "attack_damage", 0);
        stats.AbilityPower = GetFloat(j, "ability_power", 0);
        stats.Armor = GetFloat(j, "armor", 0);
        stats.MagicResist = GetFloat(j, "magic_resist", 0);
        stats.AttackSpeed = GetFloat(j, "attack_speed", 0);
        stats.AttackRating = GetFloat(j, "attack_rating", 0);
        stats.DefenceRating = GetFloat(j, "defence_rating", 0);
        stats.DodgeRating = GetFloat(j, "dodge_rating", 0);
        stats.AccuracyRating = GetFloat(j, "accuracy_rating", 0);
        stats.BlockingRating = GetFloat(j, "blocking_rating", 0);
        stats.PenetrationRating = GetFloat(j, "penetration_rating", 0);
        stats.MoveSpeedBonus = GetFloat(j, "move_speed_bonus", 0);
        return stats;
    }

    private static Trigger ParseTrigger(JsonElement j)
    {
        var trigger = new Trigger { Type = Enum.Parse<BattleTriggerType>(j.GetProperty("type").GetString()!) };
        foreach (var e in j.GetProperty("effects").EnumerateArray())
            trigger.Effects.Add(ParseEffect(e));
        return trigger;
    }

    private static Subject ParseSubject(JsonElement j)
    {
        var subject = new Subject
        {
            Type = Enum.Parse<SubjectType>(j.GetProperty("type").GetString()!),
            TargetCategory = j.TryGetProperty("target_category", out var cat) ? Enum.Parse<EffectCategory>(cat.GetString()!) : null,
        };
        if (j.TryGetProperty("target_effect_types", out var types))
            foreach (var t in types.EnumerateArray()) subject.TargetEffectTypes.Add(Enum.Parse<EffectType>(t.GetString()!));
        if (j.TryGetProperty("target_effect_tags", out var tags))
            foreach (var t in tags.EnumerateArray()) subject.TargetEffectTags.Add(Enum.Parse<EffectTag>(t.GetString()!));
        foreach (var m in j.GetProperty("modifiers").EnumerateArray())
            subject.Modifiers.Add(ParseModifier(m));
        return subject;
    }

    private static Modifier ParseModifier(JsonElement j)
    {
        var type = j.GetProperty("type").GetString()!;
        return type switch
        {
            "ChangeDamage" => new ChangeDamageModifier { Type = ModifierType.ChangeDamage, Value = StatValue.Parse(GetString(j, "value", "0")) },
            "ChangeBuffDuration" => new ChangeBuffDurationModifier { Type = ModifierType.ChangeBuffDuration, Value = StatValue.Parse(GetString(j, "value", "0")) },
            "ChangeBuffPower" => new ChangeBuffPowerModifier { Type = ModifierType.ChangeBuffPower, Value = StatValue.Parse(GetString(j, "value", "0")) },
            "ChangeChance" => new ChangeChanceModifier { Type = ModifierType.ChangeChance, Value = StatValue.Parse(GetString(j, "value", "0")) },
            "AddSubEffect" => new AddSubEffectModifier { Type = ModifierType.AddSubEffect, SubEffect = ParseEffect(j.GetProperty("sub_effect")) },
            _ => throw new FormatException($"Unknown modifier type: {type}"),
        };
    }

    private static Effect ParseEffect(JsonElement j)
    {
        var type = j.GetProperty("type").GetString()!;
        var category = j.TryGetProperty("category", out var cat) ? Enum.Parse<EffectCategory>(cat.GetString()!) : EffectCategory.Primary;
        var target = j.TryGetProperty("target", out var tgt) ? Enum.Parse<EffectTarget>(tgt.GetString()!) : EffectTarget.Other;

        var tags = new List<EffectTag>();
        if (j.TryGetProperty("tags", out var tagsElement))
            foreach (var t in tagsElement.EnumerateArray()) tags.Add(Enum.Parse<EffectTag>(t.GetString()!));

        var subEffects = new List<Effect>();
        if (j.TryGetProperty("sub_effects", out var subEffectsElement))
            foreach (var s in subEffectsElement.EnumerateArray()) subEffects.Add(ParseEffect(s));

        Effect effect = type switch
        {
            "Damage" => new DamageEffect { Type = EffectType.Damage, Damage = StatValue.Parse(GetString(j, "damage", "0")) },
            "Heal" => new HealEffect { Type = EffectType.Heal, Heal = StatValue.Parse(GetString(j, "heal", "0")) },
            "DamagePerBuffStack" => new DamagePerBuffStackEffect
            {
                Type = EffectType.DamagePerBuffStack,
                BuffId = j.GetProperty("buff_id").GetString()!,
                BuffOwner = j.TryGetProperty("buff_owner", out var o1) ? Enum.Parse<EffectTarget>(o1.GetString()!) : EffectTarget.Other,
                Damage = StatValue.Parse(GetString(j, "damage", "0")),
            },
            "Buff" or "Debuff" => new BuffEffect
            {
                Type = type == "Buff" ? EffectType.Buff : EffectType.Debuff,
                BuffId = j.GetProperty("buff_id").GetString()!,
                Stacks = StatValue.Parse(GetString(j, "stacks", "1")),
                Duration = StatValue.Parse(GetString(j, "duration", "0")),
                Power = StatValue.Parse(GetString(j, "power", "1")),
            },
            "ChanceCondition" => new ChanceConditionEffect { Type = EffectType.ChanceCondition, Chance = StatValue.Parse(GetString(j, "chance", "0")) },
            "BuffCondition" => new BuffConditionEffect
            {
                Type = EffectType.BuffCondition,
                BuffId = j.GetProperty("buff_id").GetString()!,
                RequiredStacks = GetInt(j, "required_stacks", 1),
                BuffOwner = j.TryGetProperty("buff_owner", out var o2) ? Enum.Parse<EffectTarget>(o2.GetString()!) : EffectTarget.Self,
            },
            "HealthCondition" => new HealthConditionEffect
            {
                Type = EffectType.HealthCondition,
                HealthPercent = GetFloat(j, "health_percent", 0.5f),
                LessThan = GetBool(j, "less_than", true),
            },
            "Teleport" => new TeleportEffect { Type = EffectType.Teleport, MaxDistance = StatValue.Parse(GetString(j, "max_distance", "0")) },
            "Knockback" => new KnockbackEffect { Type = EffectType.Knockback, Distance = StatValue.Parse(GetString(j, "distance", "0")), Speed = StatValue.Parse(GetString(j, "speed", "0")) },
            "RemoveBuff" => new RemoveBuffEffect
            {
                Type = EffectType.RemoveBuff,
                BuffId = j.GetProperty("buff_id").GetString()!,
                BuffOwner = j.TryGetProperty("buff_owner", out var o3) ? Enum.Parse<EffectTarget>(o3.GetString()!) : EffectTarget.Self,
                StacksToRemove = StatValue.Parse(GetString(j, "stacks_to_remove", "999")),
            },
            _ => throw new FormatException($"Unknown effect type: {type}"),
        };

        effect.Category = category;
        effect.Target = target;
        effect.Tags = tags;
        effect.SubEffects = subEffects;
        return effect;
    }

    private static string GetString(JsonElement j, string name, string fallback) =>
        j.TryGetProperty(name, out var value) ? value.GetString() ?? fallback : fallback;

    private static float GetFloat(JsonElement j, string name, float fallback) =>
        j.TryGetProperty(name, out var value) ? value.GetSingle() : fallback;

    private static int GetInt(JsonElement j, string name, int fallback) =>
        j.TryGetProperty(name, out var value) ? value.GetInt32() : fallback;

    private static bool GetBool(JsonElement j, string name, bool fallback) =>
        j.TryGetProperty(name, out var value) ? value.GetBoolean() : fallback;
}
