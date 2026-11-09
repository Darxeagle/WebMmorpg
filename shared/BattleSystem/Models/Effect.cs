/// <summary>
/// Base of the effect discriminated union ported from BattleSystemJS's Effect.ts. Fields are mutable
/// (public fields, not properties) because EffectsSolver mutates them in place while resolving a skill's
/// effect tree — e.g. ChangeDamage modifiers do `effect.Damage.Base += value`, which requires Damage to
/// be an addressable struct field, not a property backed by a getter.
/// </summary>
public abstract class Effect
{
    public EffectType Type;
    public EffectCategory Category = EffectCategory.Primary;
    public EffectTarget Target = EffectTarget.Other;
    public List<EffectTag> Tags = new();
    public List<Effect> SubEffects = new();

    /// <summary>
    /// Deep-enough clone for a single skill/buff use: MemberwiseClone copies every subclass field
    /// automatically (StatValue/Stats fields are structs, so they copy by value with no extra work),
    /// then Tags/SubEffects — the only reference-type fields — are cloned explicitly so mutating a
    /// clone's effect tree (ChangeDamage, AddSubEffect, ...) never touches the shared definition
    /// living in BattleContext.
    /// </summary>
    public Effect Clone()
    {
        var clone = (Effect)MemberwiseClone();
        clone.Tags = new List<EffectTag>(Tags);
        clone.SubEffects = SubEffects.ConvertAll(e => e.Clone());
        return clone;
    }
}
