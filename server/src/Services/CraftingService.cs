using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="CraftingController"/>, the same role <see cref="MerchantService"/> plays for
/// <see cref="MerchantController"/>: resolves the live actors for the given ids via <see cref="EntityRegistry"/> and issues the command
/// against them on the <see cref="GameLoop"/>. One-way: the client finds out what happened via the usual broadcast
/// ("CraftOpen" refresh, "Inventory"), a rejected craft sends nothing.
/// </summary>
public class CraftingService
{
    private readonly CraftingController _crafting;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public CraftingService(CraftingController crafting, EntityRegistry entities, GameLoop loop)
    {
        _crafting = crafting;
        _entities = entities;
        _loop = loop;
    }

    /// <summary>Opens <paramref name="npcId"/>'s crafting panel (walking into range first). A no-op for an NPC that is not a station.</summary>
    public Task OpenCraftAsync(int characterId, int npcId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            var station = _entities.GetNpc(npcId);
            if (player != null && station != null) _crafting.OpenCraft(player, station);
        });
        return Task.CompletedTask;
    }

    /// <summary>Crafts <paramref name="recipeId"/> at <paramref name="npcId"/> (which may be unknown/0 for a recipe with no station).</summary>
    public Task CraftItemAsync(int characterId, int npcId, int recipeId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            if (player != null) _crafting.TryCraft(player, _entities.GetNpc(npcId), recipeId);
        });
        return Task.CompletedTask;
    }
}
