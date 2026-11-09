/// <summary>
/// What makes a quest an AUTO quest (<see cref="QuestTemplate.AutoOffer"/>): one with no giver that the game itself offers to a hero when its conditions hold and the hero accepts
/// without an NPC (see QuestController.IsAutoOffered). The quest's own <see cref="QuestTemplate.MinLevel"/>, prerequisites and "not taken yet" rule apply on top of these.
/// </summary>
/// <param name="MinKills">Monsters the hero has killed in all, by hand or by Auto-battle (0 = not used).</param>
/// <param name="MinMinutes">Whole minutes since the hero was created (0 = not used); a hero created before its creation time was stored counts as old enough.</param>
/// <param name="NotAfterQuestId">A quest id (local in a location file, like every quest reference); the quest is no longer offered once the hero has taken that quest, active or completed (0 = none).</param>
/// <remarks><see cref="MinKills"/> and <see cref="MinMinutes"/> are alternatives: the trigger holds when either is reached; if only one is set it alone decides, and with both 0 there is no trigger.</remarks>
public record QuestAutoOffer(int MinKills = 0, int MinMinutes = 0, int NotAfterQuestId = 0);
