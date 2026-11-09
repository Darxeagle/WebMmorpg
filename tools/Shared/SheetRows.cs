/// <summary>
/// The ONE place the Recipes and Quests Sheet rows are parsed into their templates. Compiled into both Sheet tools (LocationSync's
/// <see cref="TableSchemas"/> and GameDataSync's Read* functions link this file, plus SheetIo.cs, from their csproj), so a column added to either
/// tab is added here once - the two readers can no longer drift apart (they used to differ in tolerance: int.Parse vs ParseIntOrDefault).
/// Blank cells read as the defaults; a malformed non-blank cell still throws. The art-cache rewrite of a quest's ImageLink is the caller's business
/// (GameDataSync downloads and re-points it; LocationSync keeps the raw link).
/// </summary>
static class SheetRows
{
    /// <summary>Recipes tab, 9 columns (A-I): TemplateId, Name, ResultItemTemplateId, OreCost, CoalCost, CraftMs (the NPC Blacksmith's recipe, A-F), then Ingredients (G, "itemId:count,itemId:count", blank = not player-craftable), StationNpcTemplateId (H, blank/0 = craft anywhere), MinLevel (I, blank/0 = none).</summary>
    public static RecipeTemplate Recipe(IList<object> row) => new(
        TemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 0)),
        Name: SheetIo.Cell(row, 1),
        ResultItemTemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 2)),
        OreCost: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 3)),
        CoalCost: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 4)),
        CraftMs: SheetIo.ParseLongOrDefault(SheetIo.Cell(row, 5)),
        Ingredients: string.IsNullOrWhiteSpace(SheetIo.Cell(row, 6)) ? null : SheetIo.Cell(row, 6).Trim(),
        StationNpcTemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 7)),
        MinLevel: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 8)));

    /// <summary>Quests tab, 23 columns (A-W; see QuestTemplate's doc comment). Column Q ("Image") is a Sheet-only convenience column and is never read; ImageLink (R) is returned raw.</summary>
    public static QuestTemplate Quest(IList<object> row) => new(
        Id: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 0)),
        Name: SheetIo.Cell(row, 1),
        Description: SheetIo.Cell(row, 2),
        GiverNpcTemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 3)),
        RequiresQuestId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 4)),
        ObjectiveKind: Enum.Parse<QuestObjectiveKind>(SheetIo.Cell(row, 5)),
        ObjectiveTemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 6)),
        ObjectiveCount: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 7)),
        RewardGold: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 8)),
        RewardItemTemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 9)),
        RewardItemCount: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 10)),
        InProgressDescription: string.IsNullOrWhiteSpace(SheetIo.Cell(row, 11)) ? null : SheetIo.Cell(row, 11),
        ExtraRequiresQuestIds: SheetIo.ParseIntList(SheetIo.Cell(row, 12)),
        RewardExp: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 13)),
        MinLevel: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 14)),
        Text: string.IsNullOrWhiteSpace(SheetIo.Cell(row, 15)) ? null : SheetIo.Cell(row, 15),
        ImageLink: string.IsNullOrWhiteSpace(SheetIo.Cell(row, 17)) ? null : SheetIo.Cell(row, 17),
        TurnInNpcTemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 18)),
        CompletionText: string.IsNullOrWhiteSpace(SheetIo.Cell(row, 19)) ? null : SheetIo.Cell(row, 19),
        RewardSkillTemplateId: SheetIo.ParseIntOrDefault(SheetIo.Cell(row, 20)),
        GrantItemTemplateIds: SheetIo.ParseIntList(SheetIo.Cell(row, 21)),
        Repeat: string.IsNullOrWhiteSpace(SheetIo.Cell(row, 22)) ? QuestRepeat.None : Enum.Parse<QuestRepeat>(SheetIo.Cell(row, 22), ignoreCase: true));
}
