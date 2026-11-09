/// <summary>
/// Ports BattleSystemJS's EffectsSolver.ts 1:1, with two deliberate deviations from the turn-based
/// source: chance rolls take an injected Random instead of calling a global RNG directly (needed to make
/// ChanceCondition tests deterministic), and Buff/Debuff duration is kept as a fractional float instead
/// of Math.Ceiling'd up to a whole turn (duration is real seconds now, not a turn count).
/// </summary>
public static class EffectsSolver
{
    public static List<Effect> SolveEffects(List<Effect> effects, IEffectTarget self, IEffectTarget target, List<Subject>? subjects, Random random)
    {
        subjects ??= new List<Subject>();
        for (var i = 0; i < effects.Count; i++)
        {
            ApplySubjects(effects[i], subjects);
            var kept = SolveEffect(effects[i], self, target, effects, random);
            if (kept is null) i--;
        }
        return effects;
    }

    public static Effect ApplySubjects(Effect effect, List<Subject> subjects)
    {
        // First pass: AddSubEffect (must run before value changes)
        foreach (var subject in subjects)
        {
            if (!MatchesSubject(effect, subject)) continue;
            foreach (var mod in subject.Modifiers)
                if (mod.Type == ModifierType.AddSubEffect) ApplyModifier(mod, effect);
        }
        // Second pass: value modifiers
        foreach (var subject in subjects)
        {
            if (!MatchesSubject(effect, subject)) continue;
            foreach (var mod in subject.Modifiers)
                if (mod.Type != ModifierType.AddSubEffect) ApplyModifier(mod, effect);
        }
        foreach (var sub in effect.SubEffects) ApplySubjects(sub, subjects);
        return effect;
    }

    public static float ResolveStatValue(StatValue v, Stats stats) =>
        v.Base
        + v.AttackDamageScaling * stats.AttackDamage / 100f
        + v.AbilityPowerScaling * stats.AbilityPower / 100f;

    private static bool MatchesSubject(Effect effect, Subject subject)
    {
        if (subject.TargetCategory is not null && subject.TargetCategory != effect.Category) return false;
        if (subject.TargetEffectTypes.Count > 0 && !subject.TargetEffectTypes.Contains(effect.Type)) return false;
        if (subject.TargetEffectTags.Count > 0 && !subject.TargetEffectTags.All(effect.Tags.Contains)) return false;
        return true;
    }

    private static void ApplyModifier(Modifier mod, Effect effect)
    {
        switch (mod.Type)
        {
            case ModifierType.ChangeDamage:
            {
                var value = ((ChangeDamageModifier)mod).Value;
                if (effect is DamageEffect damageEffect) damageEffect.Damage.Base += value.Base;
                else if (effect is DamagePerBuffStackEffect dpbsEffect) dpbsEffect.Damage.Base += value.Base;
                break;
            }
            case ModifierType.ChangeBuffDuration:
                if (effect is BuffEffect durationTarget) durationTarget.Duration.Base += ((ChangeBuffDurationModifier)mod).Value.Base;
                break;
            case ModifierType.ChangeBuffPower:
                if (effect is BuffEffect powerTarget) powerTarget.Power.Base += ((ChangeBuffPowerModifier)mod).Value.Base;
                break;
            case ModifierType.ChangeChance:
                if (effect is ChanceConditionEffect chanceTarget) chanceTarget.Chance.Base += ((ChangeChanceModifier)mod).Value.Base;
                break;
            case ModifierType.AddSubEffect:
                effect.SubEffects.Add(((AddSubEffectModifier)mod).SubEffect.Clone());
                break;
            default:
                // Every ModifierType case above, exhaustively — a genuinely new one landing here
                // silently no-opping (the pre-existing behavior) would hide a real content-authoring
                // gap instead of failing loudly at the moment it happens.
                throw new NotSupportedException($"Unhandled modifier type: {mod.Type}");
        }
    }

    private static Effect? SolveEffect(Effect effect, IEffectTarget self, IEffectTarget other, List<Effect> parent, Random random)
    {
        switch (effect)
        {
            case ChanceConditionEffect chance:
            {
                var resolvedChance = ResolveStatValue(chance.Chance, self.Stats);
                if (random.NextDouble() <= resolvedChance) MoveSubEffects(effect, parent);
                else RemoveEffect(effect, parent);
                return null;
            }
            case BuffConditionEffect buffCondition:
            {
                var owner = buffCondition.BuffOwner == EffectTarget.Self ? self : other;
                if (owner.GetBuffStacks(buffCondition.BuffId) >= buffCondition.RequiredStacks) MoveSubEffects(effect, parent);
                else RemoveEffect(effect, parent);
                return null;
            }
            case HealthConditionEffect healthCondition:
            {
                var unit = effect.Target == EffectTarget.Self ? self : other;
                var pct = unit.CurrentHp / unit.MaxHp;
                var met = healthCondition.LessThan ? pct <= healthCondition.HealthPercent : pct > healthCondition.HealthPercent;
                if (met) MoveSubEffects(effect, parent);
                else RemoveEffect(effect, parent);
                return null;
            }
            case DamageEffect damage:
                damage.Damage = new StatValue(ResolveStatValue(damage.Damage, self.Stats));
                break;
            case HealEffect heal:
                heal.Heal = new StatValue(ResolveStatValue(heal.Heal, self.Stats));
                break;
            case DamagePerBuffStackEffect dpbs:
            {
                var owner = dpbs.BuffOwner == EffectTarget.Self ? self : other;
                var stacks = owner.GetBuffStacks(dpbs.BuffId);
                var replacement = new DamageEffect
                {
                    Type = EffectType.Damage,
                    Category = dpbs.Category,
                    Target = dpbs.Target,
                    Tags = dpbs.Tags,
                    SubEffects = dpbs.SubEffects,
                    Damage = new StatValue(ResolveStatValue(dpbs.Damage, self.Stats) * stacks),
                };
                parent.Add(replacement);
                RemoveEffect(effect, parent);
                return null;
            }
            case BuffEffect buff:
                buff.Duration = new StatValue(ResolveStatValue(buff.Duration, self.Stats));
                buff.Stacks = new StatValue(MathF.Round(ResolveStatValue(buff.Stacks, self.Stats)));
                break;
            case RemoveBuffEffect:
                // Nothing to resolve — carries only a BuffId/StacksToRemove, no StatValue formula. Left
                // for UnitModel.ApplyEffectSingle to actually apply once this reaches apply time.
                break;
            case TeleportEffect teleport:
                teleport.MaxDistance = new StatValue(ResolveStatValue(teleport.MaxDistance, self.Stats));
                break;
            case KnockbackEffect knockback:
                knockback.Distance = new StatValue(ResolveStatValue(knockback.Distance, self.Stats));
                knockback.Speed = new StatValue(ResolveStatValue(knockback.Speed, self.Stats));
                break;
            default:
                // Every Effect subclass above, exhaustively — see ApplyModifier's own default case for why.
                throw new NotSupportedException($"Unhandled effect type: {effect.GetType().Name}");
        }

        for (var i = 0; i < effect.SubEffects.Count; i++)
        {
            var kept = SolveEffect(effect.SubEffects[i], self, other, effect.SubEffects, random);
            if (kept is null) i--;
        }
        return effect;
    }

    private static void MoveSubEffects(Effect effect, List<Effect> parent)
    {
        parent.AddRange(effect.SubEffects);
        RemoveEffect(effect, parent);
    }

    private static void RemoveEffect(Effect effect, List<Effect> parent) => parent.Remove(effect);
}
