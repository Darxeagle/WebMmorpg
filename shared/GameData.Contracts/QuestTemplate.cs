/// <summary>
/// Static definition of one quest — a single objective plus its reward. Authored in the "WebrpgConfig"
/// Google Sheet's Quests tab, synced to <c>Data/config/quests.json</c> by the GameDataSync tool.
/// <see cref="RequiresQuestId"/> (0 = none) chains quests together: a quest can't be accepted until its
/// prerequisite is completed — see QuestController.PrereqMet. <see cref="RewardItemTemplateId"/> is 0 for
/// a gold-only quest, the same "0/blank = not used" convention <see cref="NpcTemplate"/>'s optional
/// fields already follow. <see cref="InProgressDescription"/> is null/blank for most quests (falls back to
/// <see cref="Description"/> — see QuestController.ActiveDialogueText) — set it only when the giver should
/// say something different once the quest is underway (a reminder/nudge line) than the original offer
/// pitch. <see cref="ExtraRequiresQuestIds"/> is null for the overwhelming majority of quests (a single
/// prerequisite is enough) — set only when a finale should require multiple independent branches to each
/// be completed first (e.g. both an investigation side-quest and its main kill/collect chain), authored as
/// a comma-separated list of quest ids in the Quests tab's own column M (e.g. "13,14"), on top of the
/// primary <see cref="RequiresQuestId"/> rather than replacing it — see QuestController.PrereqMet.
/// <see cref="RewardExp"/> is 0 for a quest with no XP reward, same "0 = not used" convention as
/// <see cref="RewardItemTemplateId"/> — granted via <see cref="LevelController.GrantExp"/> on turn-in,
/// alongside (not instead of) <see cref="RewardGold"/>/the item reward.
/// <see cref="MinLevel"/> is 0 for a quest with no level requirement (same "0 = not used" convention) —
/// authored in the Quests tab's own column O. As of this writing it's a pure data field with no server-side
/// consumer yet; it exists for the quest-indicator feature (gray vs. gold !/?, gray ! meaning "offered but
/// your level is under this quest's MinLevel") to compare against <c>PlayerActor.Level</c>.
/// <see cref="Text"/> is null/blank for most quests — optional, backfilled opportunistically as content is
/// authored, NOT a required-going-forward authoring rule. It is additive to <see cref="Description"/>, not a
/// replacement or repurposing of it: <see cref="Description"/> keeps its exact current meaning/behavior (the
/// compact quest-card line shown in every quest state, already narrative-voiced for the game's newer content)
/// completely unchanged. <see cref="Text"/> is the extra WoW-style full "spoken offer" paragraph an NPC
/// delivers, shown ONLY for a not-yet-accepted (offerable) quest — see <see cref="PacketFactory.BuildDialoguePacket"/>'s
/// <c>offerable</c> projection. It has no in-progress/turn-in variant, and none is planned — that scope is
/// deliberate, not an oversight, so a future reader shouldn't reopen the question. Authored in the Quests
/// tab's own column P.
/// <see cref="ImageLink"/> is null for most quests — a 1024x512 scene/story illustration for the quest, shown
/// alongside <see cref="Text"/> in that same offer-only context. Same Drive-hosted-link-then-art-cache-downloaded
/// convention as <see cref="NpcTemplate.ImageLink"/>/<see cref="ItemTemplate.ImageLink"/> (see
/// <see cref="NpcTemplate"/>'s own doc comment) — but unlike those, this quest illustration needs no
/// BlobLink/RingLink sibling, since no background-removal/outline step applies to a rectangular scene
/// illustration, only to a square token. Authored in the Quests tab's own column R (column Q is a
/// Sheet-only <c>=IMAGE()</c> preview convenience column, never read/written by GameDataSync/LocationSync —
/// see TableSchemas.Quests).
/// <see cref="TurnInNpcTemplateId"/> is the NPC the quest is handed in to; 0 (the default, same "0 = not used"
/// convention) means the giver, so every quest authored before this field existed keeps finishing where it
/// started. Otherwise it references a Civilian/Merchant/Guard NpcTemplate (never a Monster). Authored in the Quests
/// tab's own column S. <see cref="CompletionText"/> is null/blank for a quest with no completion speech: the
/// paragraph the finisher says when the quest is handed in. Authored in the Quests tab's own column T.
/// <see cref="RewardSkillTemplateId"/> is 0 (blank, same "0 = not used" convention) for a quest that teaches nothing;
/// otherwise a player-skill <c>SkillCastTemplate.TemplateId</c> (a GLOBAL id from skill_casts.json — LocationSync's
/// IdOffset leaves it unshifted, like <see cref="NpcParams.SkillTemplateId"/>) the turn-in grants through
/// SkillBookController.Grant, even above the skill's unlock level. Authored in the Quests tab's own column U.
/// <see cref="GrantItemTemplateIds"/> is null for most quests: a "starting kit" — the ItemTemplate ids
/// (comma-separated in the Quests tab's own column V, like <see cref="ExtraRequiresQuestIds"/>) QuestController.TryAcceptQuest
/// hands to the player on ACCEPT (count 1 each, skipping any the player already owns in the bag or equipped, so
/// cancelling and re-accepting never duplicates them). Distinct from <see cref="RewardItemTemplateId"/>, which pays out on turn-in.
/// <see cref="Repeat"/> is <see cref="QuestRepeat.None"/> (blank) for an ordinary quest, otherwise the quest can be taken again on a later UTC day
/// (see <see cref="QuestRepeat"/>); authored in the Quests tab's own column W as the enum name.
/// <see cref="AutoOffer"/> is null for an ordinary quest. A quest that has it is an AUTO quest (<see cref="QuestAutoOffer"/>): it has no giver (<see cref="GiverNpcTemplateId"/> is 0, which
/// LocationSync does not shift and its build check accepts only for these quests), the game offers it to the hero itself, the hero accepts it with no NPC, and it must name its
/// <see cref="TurnInNpcTemplateId"/>. Part of the location JSON only (no Sheet column); omitted from the JSON while null.
/// </summary>
public record QuestTemplate(int Id, string Name, string Description, int GiverNpcTemplateId, int RequiresQuestId,
    QuestObjectiveKind ObjectiveKind, int ObjectiveTemplateId, int ObjectiveCount,
    int RewardGold, int RewardItemTemplateId = 0, int RewardItemCount = 0, string InProgressDescription = null,
    int[] ExtraRequiresQuestIds = null, int RewardExp = 0, int MinLevel = 0,
    string Text = null, string ImageLink = null,
    int TurnInNpcTemplateId = 0, string CompletionText = null, int RewardSkillTemplateId = 0,
    int[] GrantItemTemplateIds = null, QuestRepeat Repeat = QuestRepeat.None,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] QuestAutoOffer AutoOffer = null)
{
    /// <summary>True when the quest can be taken again on a later UTC day (<see cref="Repeat"/> is not <see cref="QuestRepeat.None"/>) - the one spelling of "repeatable"; derived, never serialized.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsRepeatable => Repeat != QuestRepeat.None;

    /// <summary>True for an auto quest (<see cref="AutoOffer"/> is set) - the one spelling of "offered by the game, not by an NPC"; derived, never serialized.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsAuto => AutoOffer != null;
}
