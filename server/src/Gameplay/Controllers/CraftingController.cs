using System.Collections.Generic;
using System.Linq;

/// <summary>
/// Gameplay-owned policy for PLAYER crafting - the same "pure mutation plus publishing the domain events that
/// report it, no network access" role <see cref="MerchantController"/> plays for shops. A recipe
/// (<see cref="RecipeTemplate"/>) is player-craftable when it names <see cref="RecipeTemplate.Ingredients"/>; it is crafted
/// at a station NPC (<see cref="RecipeTemplate.StationNpcTemplateId"/>, 0 = anywhere) by a player of at least
/// <see cref="RecipeTemplate.MinLevel"/>, instantly (<see cref="RecipeTemplate.CraftMs"/> stays Blacksmith-NPC-only). The
/// ingredients are taken from unequipped stacks through the one consume path <see cref="InventoryController.TryConsume"/>
/// (shared with the Collect-quest turn-in). Reached through <see cref="CraftingService"/>; quest progress hears about a craft
/// via <see cref="ItemCrafted"/> (this controller stays quest-ignorant, like <see cref="MerchantController"/>).
/// </summary>
public class CraftingController
{
    /// <summary>How close a player needs to be to a station - the same range a merchant uses.</summary>
    public const double InteractRange = MerchantController.InteractRange;

    private readonly GameEventBus _events;
    private readonly InventoryController _inventory;
    private readonly InteractMovementController _interact;

    public CraftingController(GameEventBus events, InventoryController inventory, InteractMovementController interact)
    {
        _events = events;
        _inventory = inventory;
        _interact = interact;
    }

    /// <summary>The player-craftable recipes <paramref name="station"/> offers (its template is a recipe's <see cref="RecipeTemplate.StationNpcTemplateId"/>), lowest level first. Empty = not a crafting station, so no Craft gossip row. Static so <see cref="NpcInteractionController"/> can read it without a second approach (see <see cref="MerchantController.PurchasableStock"/>).</summary>
    public static IReadOnlyList<RecipeTemplate> RecipesAt(NpcActor station) =>
        GameData.GetRecipes()
            .Where(r => r.IsPlayerCraftable && r.StationNpcTemplateId == station.Template.TemplateId)
            .OrderBy(r => r.MinLevel).ThenBy(r => r.TemplateId)
            .ToList();

    /// <summary>Whether <paramref name="player"/> meets <paramref name="recipe"/>'s level gate. Shared by <see cref="TryCraft"/> and the CraftOpen packet.</summary>
    public static bool MeetsLevel(PlayerActor player, RecipeTemplate recipe) => player.Level >= recipe.MinLevel;

    /// <summary>Whether the bag (unequipped stacks) holds every ingredient of <paramref name="recipe"/>. False for a recipe with no (or malformed) ingredients.</summary>
    public static bool HasIngredients(PlayerActor player, RecipeTemplate recipe)
    {
        var ingredients = recipe.GetIngredients();
        return ingredients.Count > 0 && ingredients.All(i => InventoryController.CountUnequipped(player, i.ItemTemplateId) >= i.Count);
    }

    /// <summary>The recipe-only part of <see cref="TryCraft"/>'s checks (level + ingredients, not range/station): what the CraftOpen packet reports as <c>canCraft</c>.</summary>
    public static bool CanCraft(PlayerActor player, RecipeTemplate recipe) =>
        recipe.IsPlayerCraftable && MeetsLevel(player, recipe) && HasIngredients(player, recipe);

    /// <summary>Auto-approaches <paramref name="station"/> (walking into range first, see <see cref="InteractMovementController"/>) then publishes its crafting panel (<see cref="CraftOpened"/>).</summary>
    public void OpenCraft(PlayerActor viewer, NpcActor station) =>
        _interact.Start(viewer, station, (actor, target) =>
        {
            var v = (PlayerActor)actor;
            var s = (NpcActor)target;
            var recipes = RecipesAt(s);
            if (recipes.Count > 0) _events.Publish(new CraftOpened(v, s, recipes));
        });

    /// <summary>
    /// Crafts <paramref name="recipeId"/> for <paramref name="player"/>: consumes its ingredients, adds the result item and publishes
    /// <see cref="ItemCrafted"/> (quest credit) then a refreshed <see cref="CraftOpened"/> (when there is a station panel to refresh).
    /// False with nothing changed when the recipe is unknown or not a player recipe, the station does not match or is out of range
    /// (<paramref name="station"/> may be null only for a recipe with no station), the player's level is too low, or an ingredient is missing.
    /// </summary>
    public bool TryCraft(PlayerActor player, NpcActor station, int recipeId)
    {
        var recipe = GameData.GetRecipe(recipeId);
        if (recipe == null || !recipe.IsPlayerCraftable) return false;

        if (recipe.StationNpcTemplateId != 0)
        {
            if (station == null || station.Template.TemplateId != recipe.StationNpcTemplateId) return false;
            if (!CombatController.InRange(player.Position, station.Position, InteractRange)) return false;
        }

        if (!MeetsLevel(player, recipe) || !HasIngredients(player, recipe)) return false;
        if (GameData.GetItem(recipe.ResultItemTemplateId) == null) return false;

        // HasIngredients just confirmed every line, and the ingredient item ids are distinct (TryParseIngredients), so no TryConsume can fail midway.
        foreach (var ingredient in recipe.GetIngredients())
            _inventory.TryConsume(player, ingredient.ItemTemplateId, ingredient.Count);
        _inventory.AddItem(player, recipe.ResultItemTemplateId, 1);

        _events.Publish(new ItemCrafted(player, recipe.TemplateId, recipe.ResultItemTemplateId, 1));
        if (station != null) _events.Publish(new CraftOpened(player, station, RecipesAt(station))); // refresh the open panel's have/canCraft
        return true;
    }
}
