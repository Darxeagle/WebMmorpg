/// <summary>
/// Instance-scoped registry of Skill/Buff definitions for one battle setup — deliberately not a
/// static/singleton (unlike the stale source repo's legacy BattleSystemConfigs.Default), so tests and
/// future callers can each build their own isolated context.
/// </summary>
public class BattleContext
{
    private readonly Dictionary<string, Skill> _skills = new();
    private readonly Dictionary<string, Buff> _buffs = new();

    /// <summary>
    /// Shared engine-default buffs — just an id plus a <see cref="StatusEffectKind"/> tag, no Stats/Triggers
    /// — registered here as sensible defaults for the numeric-duration call sites that have no particular
    /// content reason to author their own (NPC auto-attack Root/Fear via <c>NpcStats.InflictsRootMs</c>/
    /// <c>InflictsFearMs</c>, a skill's plain <c>RootMs</c>, and <c>HazardController</c>'s zone-slow), NOT
    /// because the engine (<see cref="BattleSystemDeserializer.ParseBuff"/>) is incapable of authoring a
    /// <see cref="StatusEffectKind"/>-tagged buff any other way — it can, via a skill's own
    /// <c>required_buffs</c> JSON (see that method's <c>status_effect</c> field), for a skill that wants a
    /// uniquely-named aura instead of sharing one of these. <c>root</c>/<c>fear</c> land on
    /// <see cref="EffectsController.ApplyResolvedEffect"/>'s <see cref="StatusEffectKind"/> dispatch — the
    /// one place their matching <c>MovementController</c> side effect (cut off in-flight movement / kick off
    /// a flee) fires, regardless of who applied them. <c>charging</c> is the one exception that stays purely
    /// self-managed by <c>MovementController.ChargeTo</c> (see that method's own doc comment for why) — its
    /// duration is computed per-dash from real travel time, never authored. <c>hazard_slow</c> is
    /// <c>HazardController</c>'s own zone-based Slow, applied/refreshed with a per-zone-set Power and an
    /// effectively-infinite duration that HazardController itself explicitly manages (removed on last exit,
    /// never left to expire on its own).
    /// </summary>
    public BattleContext()
    {
        AddBuff(new Buff { Id = "root", StatusEffect = StatusEffectKind.Root });
        AddBuff(new Buff { Id = "fear", StatusEffect = StatusEffectKind.Fear });
        AddBuff(new Buff { Id = "charging", StatusEffect = StatusEffectKind.Charging });
        AddBuff(new Buff { Id = "hazard_slow", StatusEffect = StatusEffectKind.Slow });
        AddBuff(new Buff { Id = "knocked_back", StatusEffect = StatusEffectKind.Stun });
    }

    public Skill GetSkill(string id) =>
        _skills.TryGetValue(id, out var skill) ? skill : throw new KeyNotFoundException($"Skill not found: {id}");

    public Buff GetBuff(string id) =>
        _buffs.TryGetValue(id, out var buff) ? buff : throw new KeyNotFoundException($"Buff not found: {id}");

    // Non-throwing counterparts for callers that need to handle "not found" gracefully (e.g.
    // SkillTooltipFormatter, composing a best-effort tooltip rather than crashing on an unauthored id).
    public bool TryGetSkill(string id, out Skill skill) => _skills.TryGetValue(id, out skill!);

    public bool TryGetBuff(string id, out Buff buff) => _buffs.TryGetValue(id, out buff!);

    /// <summary>Every buff registered so far (the constructor's engine defaults plus whatever AddSkill's
    /// required_buffs have pulled in) — for a caller that needs to enumerate every known buff rather than
    /// look one up by id, e.g. <see cref="BuffTooltipCache"/> precomputing a tooltip for every buff in the
    /// game, not just the ones a skill's own tooltip happens to mention.</summary>
    public IEnumerable<Buff> AllBuffs => _buffs.Values;

    public void AddSkill(Skill skill)
    {
        _skills[skill.Id] = skill;
        foreach (var buff in skill.RequiredBuffs) AddBuff(buff);
    }

    public void AddBuff(Buff buff) => _buffs[buff.Id] = buff;
}
