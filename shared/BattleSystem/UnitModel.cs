/// <summary>
/// Ports BattleSystemJS's UnitModel.ts 1:1, except BuffDurationsStep takes real elapsed seconds instead
/// of implicitly decrementing by one turn per call — see ActiveBuff.RemainingDurationSeconds.
/// </summary>
public class UnitModel : IEffectTarget
{
    // Plain private fields, not auto-properties — the constructor below assigns these directly
    // (never through the virtual CurrentHp/MaxHp properties) specifically so a derived class like
    // RpgUnitModel, which overrides both to redirect at a live HealthState, never has its override
    // invoked mid-construction (virtual dispatch already applies to a base constructor's calls in
    // C#, and RpgUnitModel's own fields aren't assigned yet at that point — see its own doc comment).
    private float _currentHp;
    private readonly float _maxHp;

    public virtual float CurrentHp { get => _currentHp; protected set => _currentHp = value; }
    public virtual float MaxHp => _maxHp;
    public Stats BaseStats { get; }
    public Stats Stats { get; private set; }
    public Dictionary<string, List<ActiveBuff>> ActiveBuffs { get; } = new();

    public UnitModel(Stats baseStats)
    {
        BaseStats = baseStats;
        _maxHp = baseStats.Health;
        _currentHp = baseStats.Health;
        Stats = baseStats;
    }

    public int GetBuffStacks(string buffId) =>
        ActiveBuffs.TryGetValue(buffId, out var list) && list.Count > 0 ? list[0].CurrentStacks : 0;

    /// <summary>True while any active buff is tagged <paramref name="kind"/> — the boolean read for Root/Fear/Charging. See <see cref="StatusEffectKind"/>.</summary>
    public bool HasStatusEffect(StatusEffectKind kind) =>
        ActiveBuffs.Values.Any(l => l.Count > 0 && l[0].Definition.StatusEffect == kind);

    /// <summary>The active buff's own Power if tagged <paramref name="kind"/>, else 0 — the magnitude read for Slow (e.g. Power -30 means 30% slower). See <see cref="StatusEffectKind"/>.</summary>
    public float GetStatusEffectPower(StatusEffectKind kind) =>
        ActiveBuffs.Values.FirstOrDefault(l => l.Count > 0 && l[0].Definition.StatusEffect == kind)?[0].Power ?? 0f;

    /// <summary>Every Subject of <paramref name="type"/> carried by any currently active buff — used to assemble the passive-modifier list EffectsSolver needs (e.g. a resist buff's OnGlobalSelfHit ChangeDamage).</summary>
    public List<Subject> GetActiveBuffSubjects(SubjectType type)
    {
        var result = new List<Subject>();
        foreach (var list in ActiveBuffs.Values)
        foreach (var active in list)
        foreach (var subject in active.Definition.Subjects)
            if (subject.Type == type) result.Add(subject);
        return result;
    }

    /// <summary>
    /// Resets CurrentHp to <paramref name="hp"/> (clamped at MaxHp) — needed because in the live game
    /// HealthState.Hp, not this UnitModel, is the actual source of truth (other systems — potions, quest
    /// rewards, respawn — can change it without going through this engine at all). Callers re-sync from
    /// HealthState.Hp immediately before resolving a hit, then read CurrentHp's delta afterward, rather
    /// than trusting this instance to have tracked every HP change on its own.
    /// </summary>
    public void SyncHp(float hp) => CurrentHp = MathF.Min(hp, MaxHp);

    public void ApplyEffectSingle(Effect effect, float power, BattleContext context)
    {
        switch (effect)
        {
            case DamageEffect damage: ApplyDamage(damage.Damage.Base, power); break;
            case HealEffect heal: ApplyHeal(heal.Heal.Base); break;
            case BuffEffect buff: ApplyBuff(buff, power, context); break;
            case RemoveBuffEffect remove: RemoveBuff(remove); break;
            default:
                // ChanceCondition/BuffCondition/HealthCondition/DamagePerBuffStack are all consumed by
                // EffectsSolver.SolveEffects before an effect tree ever reaches here (resolved away into
                // their sub-effects, or into a plain DamageEffect) — genuinely reaching this default means
                // something got applied without going through the solver first, a real bug worth failing
                // loudly on rather than silently no-opping.
                throw new NotSupportedException($"Unhandled effect type at apply time: {effect.GetType().Name}");
        }
    }

    public void OnBuffsChanged()
    {
        var final = BaseStats;
        foreach (var list in ActiveBuffs.Values)
        foreach (var active in list)
        {
            final += active.Definition.StatsBase;
            final += active.Definition.StatsPerStack * active.CurrentStacks;
        }
        Stats = final;
    }

    /// <summary>
    /// Fires every active buff's OnTick trigger whose accumulated <see cref="ActiveBuff.TimeSinceLastTickSeconds"/>
    /// has crossed its own <see cref="Buff.TickIntervalSeconds"/> — the plain-UnitModel equivalent of
    /// <see cref="FighterModel.Step"/>'s tick loop, minus the <c>Target</c>/<c>ApplyEffects</c>/
    /// <c>GetActiveBuffSubjects(OnGlobalSelfHit)</c> machinery that only makes sense for a full
    /// <see cref="FighterModel"/> (live actors deliberately use this plain base class instead — see
    /// CombatController.ResolveDamage's/SkillsController's own doc comments for why). Each buff ticks on
    /// its own independent real-time schedule: <see cref="ActiveBuff.TimeSinceLastTickSeconds"/>
    /// accumulates per-instance, starting from the moment THAT instance was created/refreshed
    /// (<c>ApplyBuff</c>), so two buffs applied at different real moments never synchronize onto a shared
    /// clock just because the same <paramref name="deltaSeconds"/> is fed to both here — see
    /// BuffTickController for the actual periodic real-world caller that drives this.
    ///
    /// Returns each due tick's already-resolved effect — cloned from <see cref="ActiveBuff.CachedTickEffects"/>
    /// (see that field's own doc comment for why a tick's StatValue is resolved once, at apply time,
    /// rather than live here), paired with whoever applied that buff (<see cref="ActiveBuff.Caster"/>) —
    /// for the CALLER to actually apply against a real actor's HP/etc. Same "engine produces effects,
    /// caller applies them" split SkillsController.ResolveSkillEffects/ApplyResolvedEffect already
    /// establishes for a skill's own effects. A buff whose <see cref="ActiveBuff.CachedTickEffects"/> was
    /// never populated (nothing populates it for a buff with no OnTick trigger — see
    /// SkillsController.ApplyResolvedEffect) is silently skipped every call, same as
    /// <see cref="FighterModel.Step"/>'s own <c>if (tickTrigger is null) continue</c>.
    ///
    /// Still calls <see cref="BuffDurationsStep"/> at the end — ticks first, then duration decay, same
    /// order <see cref="FighterModel.Step"/> already uses — so duration expiry/removal behavior is
    /// completely unchanged.
    /// </summary>
    public List<(object? Caster, Effect Effect)> FireDueTicks(float deltaSeconds)
    {
        var fired = new List<(object?, Effect)>();

        foreach (var list in ActiveBuffs.Values)
        {
            foreach (var active in list)
            {
                if (active.CachedTickEffects is null) continue;

                active.TimeSinceLastTickSeconds += deltaSeconds;
                while (active.TimeSinceLastTickSeconds >= active.Definition.TickIntervalSeconds)
                {
                    active.TimeSinceLastTickSeconds -= active.Definition.TickIntervalSeconds;
                    foreach (var effect in active.CachedTickEffects)
                        fired.Add((active.Caster, effect.Clone()));
                }
            }
        }

        BuffDurationsStep(deltaSeconds);
        return fired;
    }

    public void BuffDurationsStep(float deltaSeconds)
    {
        foreach (var id in ActiveBuffs.Keys.ToList())
        {
            var list = ActiveBuffs[id];
            for (var i = list.Count - 1; i >= 0; i--)
            {
                list[i].RemainingDurationSeconds -= deltaSeconds;
                if (list[i].RemainingDurationSeconds <= 0) list.RemoveAt(i);
            }
            if (list.Count == 0) ActiveBuffs.Remove(id);
        }
        OnBuffsChanged();
    }

    private void ApplyDamage(float baseDamage, float power)
    {
        var damage = MathF.Floor(baseDamage * power);
        CurrentHp = MathF.Max(0, CurrentHp - damage);
    }

    private void ApplyHeal(float baseHeal)
    {
        CurrentHp = MathF.Min(MaxHp, CurrentHp + MathF.Floor(baseHeal));
    }

    private void ApplyBuff(BuffEffect effect, float power, BattleContext context)
    {
        var definition = context.GetBuff(effect.BuffId);
        if (!ActiveBuffs.TryGetValue(effect.BuffId, out var list))
        {
            list = new List<ActiveBuff>();
            ActiveBuffs[effect.BuffId] = list;
        }

        var existing = list.Count > 0 ? list[0] : null;
        if (existing is null || !definition.IsUnique)
        {
            var addStacks = MathF.Min(effect.Stacks.Base == 0 ? 1 : effect.Stacks.Base, definition.StacksMax);
            list.Add(new ActiveBuff
            {
                Definition = definition,
                CurrentStacks = (int)addStacks,
                Power = effect.Power.Base * power,
                Applier = effect.Target,
                RemainingDurationSeconds = effect.Duration.Base,
            });
        }
        else
        {
            var addStacks = MathF.Min(effect.Stacks.Base == 0 ? 1 : effect.Stacks.Base, definition.StacksMax - existing.CurrentStacks);
            existing.CurrentStacks += (int)addStacks;
            existing.RemainingDurationSeconds = MathF.Max(existing.RemainingDurationSeconds, effect.Duration.Base);
            // Source drops the `effect.power.base *` multiplication on this refresh branch (only the
            // new-stack branch above has it) — porting that asymmetry looked like an unintentional gap
            // with nothing depending on it, so this uses the same formula both branches.
            existing.Power = effect.Power.Base * power;
        }

        OnBuffsChanged();
    }

    private void RemoveBuff(RemoveBuffEffect effect)
    {
        if (!ActiveBuffs.TryGetValue(effect.BuffId, out var list)) return;

        var toRemove = effect.StacksToRemove.Base;
        var definition = list.Count > 0 ? list[0].Definition : null;

        if (toRemove >= 999 || definition is null || !definition.IsUnique)
        {
            ActiveBuffs.Remove(effect.BuffId);
        }
        else
        {
            var active = list[0];
            active.CurrentStacks -= (int)MathF.Min(toRemove, active.CurrentStacks);
            if (active.CurrentStacks == 0) ActiveBuffs.Remove(effect.BuffId);
        }

        OnBuffsChanged();
    }
}
