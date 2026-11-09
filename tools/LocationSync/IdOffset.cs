/// <summary>
/// Shifts every id field a table type carries — primary key AND any cross-reference into another table —
/// by a location's <c>LocationId * 1,000,000</c> offset. Push calls these with a positive offset (local ids
/// -&gt; sheet-global ids); pull calls them with the negated offset (sheet-global -&gt; local) to regenerate
/// a location's own JSON. <see cref="Shift"/> leaves 0 untouched in both directions — every "0 = none"
/// optional reference (<see cref="QuestTemplate.RequiresQuestId"/>, <see cref="PoiSpawnerParams.BossTemplateId"/>,
/// etc.) must stay exactly 0, never become a location's own base offset. A primary key/required reference
/// is never 0 for a real row, so those go through the unconditional <c>+offset</c> instead — this is
/// deliberate, not an oversight: a real primary key colliding with the "none" sentinel would already be a
/// data bug worth surfacing, not silently swallowing it the way <see cref="Shift"/> would.
/// </summary>
static class IdOffset
{
    public static int Shift(int id, int offset) => id == 0 ? 0 : id + offset;

    public static NpcTemplate Offset(NpcTemplate t, int offset) => t with { TemplateId = t.TemplateId + offset };

    public static ItemTemplate Offset(ItemTemplate t, int offset) => t with { TemplateId = t.TemplateId + offset };

    public static EquipmentTemplate Offset(EquipmentTemplate t, int offset) => t with { TemplateId = t.TemplateId + offset };

    public static ResourceNodeTemplate Offset(ResourceNodeTemplate t, int offset) => t with
    {
        TemplateId = t.TemplateId + offset,
        YieldItemTemplateId = Shift(t.YieldItemTemplateId, offset)
    };

    public static RecipeTemplate Offset(RecipeTemplate t, int offset) => (t with
    {
        TemplateId = t.TemplateId + offset,
        ResultItemTemplateId = Shift(t.ResultItemTemplateId, offset),
        StationNpcTemplateId = Shift(t.StationNpcTemplateId, offset) // 0 = no station, stays 0
    }).WithIngredientItemIds(id => id + offset); // each item id inside Ingredients is a local ItemTemplate id

    public static PoiSpawnerTemplate Offset(PoiSpawnerTemplate t, int offset) => t with
    {
        Id = t.Id + offset,
        TemplateId = t.TemplateId + offset,
        Params = t.Params with { BossTemplateId = Shift(t.Params.BossTemplateId, offset) }
    };

    public static QuestTemplate Offset(QuestTemplate t, int offset) => t with
    {
        Id = t.Id + offset,
        GiverNpcTemplateId = Shift(t.GiverNpcTemplateId, offset), // 0 = an auto quest (no giver, the build check demands a giver of every other quest), stays 0
        RequiresQuestId = Shift(t.RequiresQuestId, offset),
        TurnInNpcTemplateId = Shift(t.TurnInNpcTemplateId, offset), // 0 = the giver, stays 0
        ObjectiveTemplateId = ObjectiveId(t, offset),
        RewardItemTemplateId = Shift(t.RewardItemTemplateId, offset),
        // RewardSkillTemplateId is deliberately NOT shifted: it is a GLOBAL id of skill_casts.json (like NpcParams.SkillTemplateId), not a location row.
        ExtraRequiresQuestIds = t.ExtraRequiresQuestIds?.Select(id => Shift(id, offset)).ToArray(),
        GrantItemTemplateIds = t.GrantItemTemplateIds?.Select(id => Shift(id, offset)).ToArray(),
        AutoOffer = t.AutoOffer == null ? null : t.AutoOffer with { NotAfterQuestId = Shift(t.AutoOffer.NotAfterQuestId, offset) }
    };

    // What the objective id points at is QuestObjectiveKind.TargetTable() (the one shared definition). None (no objective, 0
    // stays 0), Group (Track: a Discover trigger's Params.GroupId, a free-standing number, not a row id) and Skill (a GLOBAL
    // skill_casts.json id, like RewardSkillTemplateId) are never shifted. Every other table holds location rows, shifted by
    // the offset: a trigger id goes through Shift (0 stays 0), and so do the kinds where 0 means "any" (ZeroMeansAny); the rest
    // take the plain +offset so a 0 target surfaces as the data bug it is. A kind with no TargetTable entry throws instead of
    // being shifted by default.
    private static int ObjectiveId(QuestTemplate t, int offset) => t.ObjectiveKind.TargetTable() switch
    {
        QuestObjectiveTable.None or QuestObjectiveTable.Group or QuestObjectiveTable.Skill => t.ObjectiveTemplateId,
        QuestObjectiveTable.Trigger => Shift(t.ObjectiveTemplateId, offset),
        QuestObjectiveTable.Npc or QuestObjectiveTable.Resource or QuestObjectiveTable.Item
            => t.ObjectiveKind.ZeroMeansAny() ? Shift(t.ObjectiveTemplateId, offset) : t.ObjectiveTemplateId + offset,
        var table => throw new ArgumentOutOfRangeException(nameof(t), table, "Unhandled quest objective table in IdOffset.")
    };

    // Params are never touched (GroupId/PointOrder are free-standing numbers). Value is offset ONLY for the two
    // SubTypes whose Value is a row id written as text: SpawnAmbush (an NpcTemplateId) and ToggleHazard (the linked
    // Hazard row's TemplateId). Both are authored LOCAL in location-data.json like every other reference, so push,
    // pull and build stay consistent. Every other Value (damage, multiplier, lore text, clue text) is left alone.
    public static TriggerTemplate Offset(TriggerTemplate t, int offset) => t with
    {
        TemplateId = t.TemplateId + offset,
        Value = t.SubType is TriggerSubType.SpawnAmbush or TriggerSubType.ToggleHazard && int.TryParse(t.Value, out var id)
            ? Shift(id, offset).ToString()
            : t.Value
    };

    public static NpcLootRow Offset(NpcLootRow t, int offset) => t with
    {
        NpcTemplateId = t.NpcTemplateId + offset,
        ItemTemplateId = t.ItemTemplateId + offset
    };

    public static MerchantStockEntry Offset(MerchantStockEntry t, int offset) => t with
    {
        NpcTemplateId = t.NpcTemplateId + offset,
        ItemTemplateId = t.ItemTemplateId + offset,
        RequiresQuestId = Shift(t.RequiresQuestId, offset)
    };
}
