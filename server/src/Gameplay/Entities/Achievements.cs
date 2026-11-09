using System.Collections.Generic;

/// <summary>What has to happen for an <see cref="AchievementTemplate"/> to unlock. Evaluated by <see cref="ProgressionController"/> on the matching domain event.</summary>
public enum AchievementCondition
{
    /// <summary>The player lands the killing blow on any NPC (<see cref="ActorDamaged"/>).</summary>
    KillAny,
    /// <summary>The killing blow on the NPC template <see cref="AchievementTemplate.Arg"/>.</summary>
    KillTemplate,
    /// <summary>The player crafts anything (<see cref="ItemCrafted"/>).</summary>
    Craft,
    /// <summary>The quest <see cref="AchievementTemplate.Arg"/> is Completed (<see cref="PlayerQuestsChanged"/>).</summary>
    QuestCompleted,
    /// <summary>The player has reached level <see cref="AchievementTemplate.Arg"/> (<see cref="PlayerLeveledUp"/>).</summary>
    ReachLevel,
    /// <summary>The player is at the level cap (<see cref="LevelingConfig.MaxLevel"/>, resolved when evaluated, so retuning the cap needs no edit here) - <see cref="PlayerLeveledUp"/>.</summary>
    ReachMaxLevel,
    /// <summary>Every Discovery Log place of the player's map is discovered (<see cref="PlayerDiscovered"/>).</summary>
    DiscoveryLogComplete,
}

/// <summary>
/// One achievement. <paramref name="Id"/> is STORED (<see cref="CharacterMilestone.RefId"/>, kind Achievement) and sent on the wire: never renumber
/// or reuse an id. <paramref name="Title"/> is the optional title the achievement grants — data only for now (no nameplate, no title picker yet).
/// <paramref name="Arg"/> is the condition's parameter (template id / quest id / level; unused by the others, including ReachMaxLevel, whose level is the configured cap).
/// </summary>
public record AchievementTemplate(int Id, string Name, string Description, string Title, AchievementCondition Condition, int Arg = 0);

/// <summary>
/// THE achievement table (code, not a Sheet tab: a Sheet tab would need a tab, a LocationSync schema, a GameData loader, IdOffset and
/// validation, which is not worth it for about a dozen rows). The one place an achievement is defined; <see cref="ProgressionController"/>
/// evaluates it and <see cref="PacketFactory"/> sends it. Boss and quest ids are the real Hearthfield ids (2,000,000 + local id): the four
/// GuardedBoss lairs (Granary King 27, Toll-Master Varg 31, Coven Mother 42, Kaelthorn the Oathbreaker 46) and the Oathbreaker quest (local 30);
/// a test pins that each boss id is a GuardedBoss boss in the shipped data, so renumbering content fails loudly.
/// </summary>
public static class Achievements
{
    public static readonly IReadOnlyList<AchievementTemplate> All = new List<AchievementTemplate>
    {
        new(1, "First Blood", "Победить первого монстра.", null, AchievementCondition.KillAny),
        new(2, "Granary King Slain", "Победить Короля закромов.", "Rat Catcher", AchievementCondition.KillTemplate, 2000027),
        new(3, "Toll-Master Slain", "Победить Сборщика пошлин Варга.", "Road Warden", AchievementCondition.KillTemplate, 2000031),
        new(4, "Coven Broken", "Победить Мать шабаша.", "Witchbane", AchievementCondition.KillTemplate, 2000042),
        new(5, "Oathbreaker Slain", "Победить Кельторна Клятвопреступника.", "Oathslayer", AchievementCondition.KillTemplate, 2000046),
        new(6, "Hero of Hearthfield", "Выполнить задание «Клятвопреступник».", "Hero of Hearthfield", AchievementCondition.QuestCompleted, 2000030),
        new(7, "Handiwork", "Создать свою первую вещь.", null, AchievementCondition.Craft),
        new(8, "Seasoned", "Достичь 5-го уровня.", null, AchievementCondition.ReachLevel, 5),
        new(9, "Veteran", "Достичь 10-го уровня.", "Veteran", AchievementCondition.ReachLevel, 10),
        new(10, "Champion", "Достичь максимального уровня.", "Champion", AchievementCondition.ReachMaxLevel),
        new(11, "Cartographer", "Открыть все места из журнала открытий.", "Pathfinder", AchievementCondition.DiscoveryLogComplete),
    };
}
