/// <summary>A living monster as the start picker sees it: where it stands, its level and whether it attacks on sight.</summary>
public readonly record struct MonsterSighting(Position Pos, int Level, bool Aggressive);

/// <summary>
/// Where a "create for me" hero starts its auto-battle: pure geometry over the monsters alive right now. A monster is dangerous for a fresh hero when it attacks on
/// sight or is more than <c>levelAllowance</c> levels above the hero's level (<see cref="EngagementOptions.HeroLevelAllowance"/>); the rest is prey. The start is the position of the prey that has the most other prey within the hunt radius, and it is a
/// hard rule, not a preference, that no dangerous monster is within that radius of it (a level-1 hero is not meant to meet a boss or a pack of aggressive monsters).
/// </summary>
public static class HeroStart
{
    /// <summary>
    /// The position of the best prey for which <paramref name="isAllowed"/> holds and no dangerous monster is within <paramref name="huntRadius"/>, or null when there is none.
    /// Ties go to the prey met first in <paramref name="monsters"/>.
    /// </summary>
    public static Position? Pick(IReadOnlyList<MonsterSighting> monsters, int heroLevel, int levelAllowance, double huntRadius, Func<Position, bool> isAllowed)
    {
        var prey = monsters.Where(m => !IsDangerous(m, heroLevel, levelAllowance)).ToList();
        var dangerous = monsters.Where(m => IsDangerous(m, heroLevel, levelAllowance)).ToList();

        Position? best = null;
        int bestScore = -1;
        foreach (var candidate in prey)
        {
            if (!isAllowed(candidate.Pos) || !IsSafe(candidate.Pos, dangerous, huntRadius)) continue;
            int score = prey.Count(other => CombatController.Distance(candidate.Pos, other.Pos) <= huntRadius);
            if (score > bestScore)
            {
                best = candidate.Pos;
                bestScore = score;
            }
        }
        return best;
    }

    public static bool IsDangerous(MonsterSighting monster, int heroLevel, int levelAllowance) => monster.Aggressive || monster.Level > heroLevel + levelAllowance;

    /// <summary>No dangerous monster within <paramref name="huntRadius"/> of <paramref name="pos"/>.</summary>
    public static bool IsSafe(Position pos, IEnumerable<MonsterSighting> dangerous, double huntRadius) =>
        dangerous.All(m => CombatController.Distance(pos, m.Pos) > huntRadius);
}
