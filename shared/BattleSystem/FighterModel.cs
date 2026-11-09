/// <summary>
/// Ports BattleSystemJS's FighterModel.ts 1:1, except: Step(deltaSeconds) replaces step() — see the
/// tick-cadence accumulator on ActiveBuff — and the constructor takes an injectable Random (source calls
/// Math.random() directly with no seam) so ChanceCondition-driven behavior can be tested deterministically.
/// </summary>
public class FighterModel : UnitModel
{
    public FighterModel Target = null!;
    public List<Skill> Skills;
    public List<Subject> ExtraGlobalSubjects = new();

    private List<Subject> _skillsGlobalSubjects;
    private readonly Random _random;

    public FighterModel(Stats baseStats, List<Skill>? skills = null, Random? random = null) : base(baseStats)
    {
        Skills = skills ?? new List<Skill>();
        _skillsGlobalSubjects = CollectGlobalSubjects(Skills);
        _random = random ?? Random.Shared;
    }

    public void SetTarget(FighterModel target) => Target = target;

    public void SetSkills(List<Skill> skills)
    {
        Skills = skills;
        _skillsGlobalSubjects = CollectGlobalSubjects(skills);
    }

    public List<Effect> UseSkill(Skill skill, BattleContext context)
    {
        var allEffects = new List<Effect>();
        var power = GetDamageRating();

        foreach (var trigger in skill.Triggers)
        {
            var effects = trigger.Effects.ConvertAll(e => e.Clone());

            if (trigger.Type == BattleTriggerType.OnCast)
            {
                // No subject modifiers for OnCast — self effects fire as-is.
                EffectsSolver.SolveEffects(effects, this, Target, null, _random);
                foreach (var e in effects) ApplyEffects(e, power, context);
                allEffects.AddRange(effects);
            }
            else if (trigger.Type == BattleTriggerType.OnTargetHit)
            {
                var subjects = new List<Subject>();
                foreach (var s in skill.Subjects) if (s.Type == SubjectType.OnThisHit) subjects.Add(s);
                subjects.AddRange(_skillsGlobalSubjects);
                subjects.AddRange(GetActiveBuffSubjects(SubjectType.OnGlobalTargetHit));
                subjects.AddRange(ExtraGlobalSubjects);

                EffectsSolver.SolveEffects(effects, this, Target, subjects, _random);
                foreach (var e in effects) ApplyEffects(e, power, context);
                allEffects.AddRange(effects);
            }
        }

        return allEffects;
    }

    public void ApplyEffects(Effect effect, float power, BattleContext context)
    {
        var unit = effect.Target == EffectTarget.Self ? this : Target;
        unit.ApplyEffectSingle(effect, power, context);

        // Fire the buff's OnApply trigger when a Buff/Debuff effect is applied.
        if (effect is BuffEffect buffEffect)
        {
            var definition = context.GetBuff(buffEffect.BuffId);
            var onApply = definition.Triggers.Find(t => t.Type == BattleTriggerType.OnApply);
            if (onApply is not null)
            {
                var onApplyEffects = onApply.Effects.ConvertAll(e => e.Clone());
                EffectsSolver.SolveEffects(onApplyEffects, this, Target, null, _random);
                foreach (var e in onApplyEffects) ApplyEffects(e, power, context);
            }
        }

        foreach (var sub in effect.SubEffects) ApplyEffects(sub, power, context);
    }

    public (List<Effect> SelfEffects, List<Effect> OtherEffects) Step(float deltaSeconds, BattleContext context)
    {
        var selfEffects = new List<Effect>();
        var otherEffects = new List<Effect>();

        foreach (var list in ActiveBuffs.Values)
        {
            foreach (var active in list)
            {
                var tickTrigger = active.Definition.Triggers.Find(t => t.Type == BattleTriggerType.OnTick);
                if (tickTrigger is null) continue;

                active.TimeSinceLastTickSeconds += deltaSeconds;
                while (active.TimeSinceLastTickSeconds >= active.Definition.TickIntervalSeconds)
                {
                    active.TimeSinceLastTickSeconds -= active.Definition.TickIntervalSeconds;

                    var effects = tickTrigger.Effects.ConvertAll(e => e.Clone());
                    var selfHitSubjects = GetActiveBuffSubjects(SubjectType.OnGlobalSelfHit);

                    if (active.Applier == EffectTarget.Self)
                    {
                        EffectsSolver.SolveEffects(effects, this, Target, selfHitSubjects, _random);
                        foreach (var e in effects) ApplyEffects(e, active.Power, context);
                        selfEffects.AddRange(effects);
                    }
                    else
                    {
                        // Buff placed by the opponent: scale using the opponent's (Target's) stats.
                        EffectsSolver.SolveEffects(effects, Target, this, selfHitSubjects, _random);
                        foreach (var e in effects) ApplyEffects(e, active.Power, context);
                        otherEffects.AddRange(effects);
                    }
                }
            }
        }

        BuffDurationsStep(deltaSeconds);
        return (selfEffects, otherEffects);
    }

    public float GetDamageRating() =>
        (Stats.AttackRating / 100f + 1f) / (Target.Stats.DefenceRating / 100f + 1f);

    private static List<Subject> CollectGlobalSubjects(List<Skill> skills)
    {
        var result = new List<Subject>();
        foreach (var skill in skills)
        foreach (var subject in skill.Subjects)
            if (subject.Type == SubjectType.OnGlobalTargetHit) result.Add(subject);
        return result;
    }
}
