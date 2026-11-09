/// <summary>
/// Named "Battle"TriggerType (not plain "TriggerType" as SkillSystem.md's own C# pseudocode proposes)
/// because shared/GameData.Contracts/TriggerType.cs already owns that name for an unrelated map
/// hazard/interactable classification — the two would collide anywhere both are in scope.
/// </summary>
public enum BattleTriggerType
{
    // Skill triggers
    OnCast,
    OnTargetHit,
    // Buff triggers
    OnApply,
    OnTick,
}
