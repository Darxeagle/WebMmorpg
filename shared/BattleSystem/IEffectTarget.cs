/// <summary>
/// The shape EffectsSolver needs from a combatant — mirrors UnitModel.asTarget()'s structural type from
/// the TS source. UnitModel implements this directly (C# is nominally typed, so no wrapper is needed).
/// </summary>
public interface IEffectTarget
{
    Stats Stats { get; }
    float CurrentHp { get; }
    float MaxHp { get; }
    int GetBuffStacks(string buffId);
}
