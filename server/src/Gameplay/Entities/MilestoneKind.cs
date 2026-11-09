/// <summary>
/// What a <see cref="CharacterMilestone"/> row is about. The numbers are STORED (an int column), so never renumber and only append.
/// Discovery and Achievement are used today (see <see cref="ProgressionController"/>); Hint (a tutorial hint already shown)
/// and Recipe (a learned recipe) are reserved so later features share the one table instead of adding another.
/// </summary>
public enum MilestoneKind
{
    /// <summary>A Discovery Log place: <see cref="CharacterMilestone.RefId"/> is the ZoneEnter/PointEnter trigger row's <see cref="TriggerTemplate.TemplateId"/>.</summary>
    Discovery = 0,
    /// <summary>An unlocked achievement: RefId is the <see cref="AchievementTemplate.Id"/>.</summary>
    Achievement = 1,
    /// <summary>Reserved: a tutorial hint the character has seen.</summary>
    Hint = 2,
    /// <summary>Reserved: a recipe the character has learned.</summary>
    Recipe = 3,
}
