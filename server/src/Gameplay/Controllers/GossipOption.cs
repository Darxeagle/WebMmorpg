/// <summary>Which kind of thing a <see cref="GossipOption"/> row leads to — see <see cref="NpcInteractionController"/>.</summary>
/// <summary>Quest and Merchant are the original rows; Craft is appended (the numeric order stays stable; the name goes on the wire as a string).</summary>
public enum GossipOptionKind { Quest, Merchant, Craft }

/// <summary>
/// One row in an <see cref="NpcGossipOpened"/> menu — computed by <see cref="NpcInteractionController.Interact"/>,
/// never authored data. A <see cref="GossipOptionKind.Quest"/> row carries <see cref="QuestId"/> (so picking
/// it can re-open the dialogue panel focused on just that quest — see <see cref="QuestController.OpenDialogue"/>'s
/// <c>focusQuestId</c>) and <see cref="Indicator"/> (the same gold-!/gray-?/etc icon <see cref="QuestController.IndicatorFor"/>
/// computes for the overworld nameplate, reused here so a gossip row's icon matches what the player already
/// saw floating above the NPC before they clicked). A <see cref="GossipOptionKind.Merchant"/> row carries
/// neither — both are null, there's exactly one possible per NPC, and picking it goes straight to
/// <see cref="MerchantOpened"/> with no quest-style focus concept to thread through. A <see cref="GossipOptionKind.Craft"/> row
/// (an NPC that is the station of at least one player recipe, see <see cref="CraftingController.RecipesAt"/>) has the same
/// shape and opens the crafting panel (<see cref="CraftOpened"/>).
/// </summary>
public record GossipOption(GossipOptionKind Kind, string Name, int? QuestId = null, QuestIndicator? Indicator = null);
