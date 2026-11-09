using System.Linq.Expressions;

public class Character
{
    public int Id { get; set; }
    public int AccountId { get; set; }
    public string Name { get; set; }
    public int Level { get; set; }
    public int Experience { get; set; }
    public int X { get; set; }
    public int Y { get; set; }
    public int Z { get; set; }
    public int Gold { get; set; }
    public string MapId { get; set; } = WorldConfig.DefaultMap;

    /// <summary>Monsters the hero has killed in all, by hand or by Auto-battle (<see cref="PlayerActor.Kills"/>); saved together with the experience.</summary>
    public int Kills { get; set; }

    /// <summary>When the hero was created (UTC); null for a hero created before this column existed (<see cref="PlayerActor.CreatedUtc"/>).</summary>
    public DateTime? CreatedUtc { get; set; }

    // The away log (AwayLog): what the hero did while it fought as an orphan with nobody connected. Written by PlayerService, cleared when a connection next reaches the hero;
    // a character that never left with Auto-battle on has nulls and 0.

    /// <summary>When the hero became an orphan; null when there is no away log.</summary>
    public DateTime? AwaySinceUtc { get; set; }

    /// <summary>The hero's level at <see cref="AwaySinceUtc"/>.</summary>
    public int? AwayStartLevel { get; set; }

    /// <summary>Monsters the orphan killed since <see cref="AwaySinceUtc"/>.</summary>
    public int AwayKills { get; set; }

    /// <summary>Why the orphan's Auto-battle stopped: "died", "timeout", "error" or "found"; null while it still ran when last saved.</summary>
    public string? AwayStopReason { get; set; }

    public DateTime? AwayStoppedUtc { get; set; }

    /// <summary>When the orphan last gained a level since <see cref="AwaySinceUtc"/>; null if it gained none.</summary>
    public DateTime? AwayLastLevelUpUtc { get; set; }

    /// <summary>"The hero has an away log" (<see cref="AwaySinceUtc"/> is set): the one definition, as an expression so a query can apply it in the database; <see cref="HasAway"/> is the same rule for a loaded row.</summary>
    public static readonly Expression<Func<Character, bool>> HasAwayLog = c => c.AwaySinceUtc != null;

    private static readonly Func<Character, bool> HasAwayLogCompiled = HasAwayLog.Compile();

    public bool HasAway => HasAwayLogCompiled(this);

    /// <summary>The away columns as an <see cref="AwayLog"/>, or null when the hero has none; with <see cref="WriteAway"/> the single mapping between the two. A log saved before the start level was recorded reads as starting at the current level.</summary>
    public AwayLog? ReadAway() =>
        HasAway ? new AwayLog(AwaySinceUtc!.Value, AwayStartLevel ?? Level, AwayKills, AwayStopReason, AwayStoppedUtc, AwayLastLevelUpUtc) : null;

    /// <summary>Writes every away column from <paramref name="log"/> (an older log's values are replaced, not merged), or clears them all when it is null.</summary>
    public void WriteAway(AwayLog? log)
    {
        AwaySinceUtc = log?.SinceUtc;
        AwayStartLevel = log?.StartLevel;
        AwayKills = log?.Kills ?? 0;
        AwayStopReason = log?.StopReason;
        AwayStoppedUtc = log?.StoppedUtc;
        AwayLastLevelUpUtc = log?.LastLevelUpUtc;
    }
}
