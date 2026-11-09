using System;

/// <summary>
/// One thing a character has accomplished or unlocked, forever (a Discovery Log place, an achievement; see <see cref="MilestoneKind"/>).
/// Unique per (<see cref="CharacterId"/>, <see cref="Kind"/>, <see cref="RefId"/>). APPEND-ONLY: <see cref="PlayerService.PersistMilestoneAsync"/>
/// inserts one row at the moment of the unlock and nothing ever rewrites or deletes them, unlike the wholesale-replaced
/// <see cref="CharacterQuest"/>/<see cref="CharacterSkill"/>. Loaded into <see cref="PlayerActor.Milestones"/> by <see cref="PlayerService.LoadAsync"/>.
/// </summary>
public class CharacterMilestone
{
    public int Id { get; set; }
    public int CharacterId { get; set; }
    public MilestoneKind Kind { get; set; }

    /// <summary>The id of the thing unlocked, meaning depends on <see cref="Kind"/> (a trigger template id for Discovery, an achievement id for Achievement).</summary>
    public int RefId { get; set; }

    public DateTime UnlockedAtUtc { get; set; }
}
