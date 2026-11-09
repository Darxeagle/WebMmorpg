/// <summary>Mana/MP — exact mirror of <see cref="HealthState"/>. A resource-cost gate for skill casts (see <see cref="SkillsController"/>), not a public health-bar concept — broadcast owner-only (see <see cref="ManaChanged"/>/"ManaUpdate"). Passively regenerates for players over time (see <see cref="ManaRegenController"/>); <see cref="HealthState"/> still has no equivalent driver.</summary>
public class ManaState
{
    public int Mp { get; set; }
    public int MaxMp { get; set; }
}
