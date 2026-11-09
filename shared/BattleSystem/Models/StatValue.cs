using System.Globalization;

public struct StatValue
{
    public float Base;
    public float AttackDamageScaling;
    public float AbilityPowerScaling;

    public StatValue(float @base = 0, float attackDamageScaling = 0, float abilityPowerScaling = 0)
    {
        Base = @base;
        AttackDamageScaling = attackDamageScaling;
        AbilityPowerScaling = abilityPowerScaling;
    }

    /// <summary>Parses formula strings like "25 + 15 AD + 10 AP" per SkillSystem.md's StatValue format.</summary>
    public static StatValue Parse(string s)
    {
        var result = new StatValue();
        foreach (var raw in s.Split('+'))
        {
            var part = raw.Trim();
            if (part.EndsWith("AD")) result.AttackDamageScaling = ParseLeadingNumber(part);
            else if (part.EndsWith("AP")) result.AbilityPowerScaling = ParseLeadingNumber(part);
            else result.Base = ParseLeadingNumber(part);
        }
        return result;
    }

    private static float ParseLeadingNumber(string part)
    {
        var numberPart = part.Split(' ')[0];
        return float.Parse(numberPart, CultureInfo.InvariantCulture);
    }
}
