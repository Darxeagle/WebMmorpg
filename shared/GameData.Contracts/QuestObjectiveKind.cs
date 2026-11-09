/// <summary>What a <see cref="QuestTemplate"/>'s single objective requires — see QuestController's class doc comment for how each is tracked.</summary>
public enum QuestObjectiveKind
{
    /// <summary>Kill N of NpcTemplate <see cref="QuestTemplate.ObjectiveTemplateId"/> — progress is a persisted kill counter, incremented on a qualifying kill credited to the player.</summary>
    Kill = 0,
    /// <summary>Hold N of ItemTemplate <see cref="QuestTemplate.ObjectiveTemplateId"/> in inventory — progress is computed live from the player's current inventory count rather than tracked as a separate counter, so it's always accurate even if items are sold/dropped/gathered out of order.</summary>
    Collect = 1,
    /// <summary>Talk to N distinct live NpcTemplate <see cref="QuestTemplate.ObjectiveTemplateId"/> instances — progress is a persisted set of interacted-with NPC ids (re-talking to the same NPC doesn't double-count), credited whenever the player opens dialogue with a matching NPC (see QuestController.OpenDialogue). A non-combat, non-inventory objective for "go find and talk to X" investigation-style quest steps — most quests use ObjectiveCount 1 with a single dedicated NPC, but a higher count works too if several NPCs share the template (e.g. multiple witnesses).</summary>
    Talk = 2,
    /// <summary>Successfully gather N of ResourceNodeTemplate <see cref="QuestTemplate.ObjectiveTemplateId"/> — progress is a persisted counter, incremented once per completed gather (see <see cref="GatherCompleted"/>/QuestController's subscription), same shape as <see cref="Kill"/>'s counter. Counts completed gather *actions*, not total items yielded (a single gather can yield more than one unit) — for "hold N of the yielded item" instead, use <see cref="Collect"/> on the item itself.</summary>
    Gather = 3,
    /// <summary>Discover N authored <see cref="TrackSignTemplate"/> environmental clues, in order, from the group whose <see cref="TrackSignTemplate.GroupId"/> equals <see cref="QuestTemplate.ObjectiveTemplateId"/> — progress is the same persisted counter <see cref="Kill"/>/<see cref="Gather"/> use, credited by TrackingController/QuestController.OnTrackSignDiscovered only when the discovered sign's <see cref="TrackSignTemplate.PointOrder"/> is exactly one past the current count (discovering sign 3 before 1/2 doesn't count yet). A "follow the trail" investigation beat, distinct from <see cref="Talk"/>'s "walk up to one static NPC" — the player has to read the environment instead of following a single marker.</summary>
    Track = 4,
    /// <summary>No objective at all — the quest is ready to turn in the moment it is accepted ("go and hand this to X"). <see cref="QuestTemplate.ObjectiveTemplateId"/> and <see cref="QuestTemplate.ObjectiveCount"/> are 0. Only meaningful with a <see cref="QuestTemplate.TurnInNpcTemplateId"/> different from the giver (a None quest finishing at its own giver would be accept-then-immediately-turn-in); LocationSync validation enforces both. Appended last so the numeric values of the other members never change.</summary>
    None = 5,
    /// <summary>Have N items equipped (worn, not merely carried) of ItemTemplate <see cref="QuestTemplate.ObjectiveTemplateId"/>, 0 = any item. LIVE like <see cref="Collect"/>, no counter: progress is the number of currently equipped matching items, so a quest accepted while the item is already worn is satisfied at once, and taking it off lowers the progress again.</summary>
    Equip = 6,
    /// <summary>Use a skill N times: <see cref="QuestTemplate.ObjectiveTemplateId"/> is a global SkillCast TemplateId (skill_casts.json, never location-offset), 0 = any skill. Persisted counter, credited when a player's cast resolves (CastResolved); auto-attacks never count.</summary>
    UseSkill = 7,
    /// <summary>Sell N units to a merchant: ItemTemplate <see cref="QuestTemplate.ObjectiveTemplateId"/>, 0 = any item. Persisted counter credited by the count sold per ItemSold event (capped at the target).</summary>
    Sell = 8,
    /// <summary>Buy N units from a merchant: ItemTemplate <see cref="QuestTemplate.ObjectiveTemplateId"/>, 0 = any item. Persisted counter credited by the count bought per ItemBought event (capped at the target).</summary>
    Buy = 9,
    /// <summary>Craft N units: <see cref="QuestTemplate.ObjectiveTemplateId"/> is the RESULT ItemTemplate of the recipe, 0 = any craft. Persisted counter credited by the count made per ItemCrafted event (capped at the target).</summary>
    Craft = 10,
    /// <summary>Enter a ZoneEnter/PointEnter trigger row N times: <see cref="QuestTemplate.ObjectiveTemplateId"/> is that Triggers row's TemplateId (a location row, offset like any other). Persisted counter credited on every outside-to-inside transition, normally ObjectiveCount 1.</summary>
    EnterZone = 11
}
