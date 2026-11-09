/// <summary>
/// Static definition of a craftable item. Two consumers share the table: a Blacksmith NPC (BlacksmithJobBehavior) turns ore/coal
/// into <see cref="ResultItemTemplateId"/> over <see cref="CraftMs"/> using <see cref="OreCost"/>/<see cref="CoalCost"/>; a PLAYER crafts
/// instantly at a station NPC (CraftingController) using <see cref="Ingredients"/>. A recipe with no <see cref="Ingredients"/> is
/// NPC-only (a player can never craft it). Authored in the "WebrpgConfig" Google Sheet's Recipes tab (columns A-I), synced to
/// <c>Data/config/recipes.json</c> by the GameDataSync tool.
/// </summary>
/// <param name="Ingredients">Player recipe cost as "itemId:count,itemId:count" (ItemTemplate ids, location-local in location-data.json), or null/blank = not player-craftable. When set it overrides <see cref="OreCost"/>/<see cref="CoalCost"/> for the player path. Parse it only through <see cref="TryParseIngredients"/>/<see cref="GetIngredients"/>; never split the string anywhere else.</param>
/// <param name="StationNpcTemplateId">A live NPC of this template must be within interaction range for a player to craft; 0 = craftable anywhere (no station).</param>
/// <param name="MinLevel">Minimum player level to craft; 0 = none.</param>
public record RecipeTemplate(int TemplateId, string Name, int ResultItemTemplateId, int OreCost, int CoalCost, long CraftMs,
    string Ingredients = null, int StationNpcTemplateId = 0, int MinLevel = 0)
{
    /// <summary>One line of a player recipe's cost.</summary>
    public readonly record struct Ingredient(int ItemTemplateId, int Count);

    /// <summary>True when a player may craft this recipe (it names ingredients). A Blacksmith-only recipe (ore/coal) is not.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsPlayerCraftable => !string.IsNullOrWhiteSpace(Ingredients);

    /// <summary>
    /// The single parser for the "itemId:count,itemId:count" text. Strict: blank text parses to an empty list (true); any entry that is
    /// not two positive integers, or an item repeated twice, makes it false (the config validator reports it, the server then treats
    /// the recipe as not craftable).
    /// </summary>
    public static bool TryParseIngredients(string text, out List<Ingredient> ingredients)
    {
        ingredients = new List<Ingredient>();
        if (string.IsNullOrWhiteSpace(text)) return true;
        foreach (var part in text.Split(',', StringSplitOptions.TrimEntries))
        {
            var pair = part.Split(':', StringSplitOptions.TrimEntries);
            if (pair.Length != 2 || !int.TryParse(pair[0], out var id) || !int.TryParse(pair[1], out var count) || id <= 0 || count <= 0
                || ingredients.Exists(i => i.ItemTemplateId == id))
            {
                ingredients = new List<Ingredient>();
                return false;
            }
            ingredients.Add(new Ingredient(id, count));
        }
        return true;
    }

    /// <summary>This recipe's parsed <see cref="Ingredients"/>; empty when blank or malformed.</summary>
    public IReadOnlyList<Ingredient> GetIngredients() => TryParseIngredients(Ingredients, out var list) ? list : new List<Ingredient>();

    /// <summary>A copy whose <see cref="Ingredients"/> item ids are mapped through <paramref name="mapItemId"/> (the LocationSync id offset). Blank or malformed text is returned unchanged.</summary>
    public RecipeTemplate WithIngredientItemIds(Func<int, int> mapItemId) =>
        string.IsNullOrWhiteSpace(Ingredients) || !TryParseIngredients(Ingredients, out var list)
            ? this
            : this with { Ingredients = string.Join(",", list.Select(i => $"{mapItemId(i.ItemTemplateId)}:{i.Count}")) };
}
