using System.Threading.Tasks;

public interface IActor : IEntity
{
    MovementState Movement { get; }
    HealthState Health { get; }
    /// <summary>Mana/MP — a skill cast's resource cost gate (see <see cref="SkillsController"/>). Always present (never null), same as <see cref="Health"/>; NPCs simply never spend it (default-constructed <c>Mp=0, MaxMp=0</c> — they don't cast skills).</summary>
    ManaState Mana { get; }
    UnitModel Battle { get; }
    double MovementSpeed { get; }
}
