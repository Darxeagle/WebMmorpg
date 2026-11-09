/// <summary>
/// Deterministic stand-in for the Random the ported BattleSystem engine injects into FighterModel, so
/// ChanceCondition-driven tests (fiery_blade's burn chance, bloodthirst's bleed chance) can force a
/// guaranteed hit or miss instead of depending on a lucky seed.
/// </summary>
public class FixedRandom : Random
{
    private readonly double _value;
    public FixedRandom(double value) => _value = value;
    public override double NextDouble() => _value;
}
