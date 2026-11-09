using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Verifies <see cref="InventoryController.TryInspect"/> — reading an item's <see cref="ItemTemplate.InspectText"/>
/// without touching inventory state, the mechanism a quest/lore item (e.g. the Coven Ledger Page) uses to read as discovered/examined rather than an inert Collect-objective counter.
/// Runs against real synced items.json, same "just use the real production data" approach <see cref="QuestTests"/>
/// takes — except the "no text authored" case, which every real item now has (they all carry flavor text), so
/// that one instead adds a raw <see cref="ItemInstance"/> straight to the actor's bag for a template id that
/// doesn't exist in the catalog at all, hitting the exact same <c>template?.InspectText == null</c> branch.
/// </summary>
public class ItemInspectTests
{
    private static int LoreItemId => HearthData.Item("Coven Ledger Page").TemplateId; // a non-stackable lore item with InspectText authored
    private const int UnknownTemplateId = 999999;  // not in the catalog — GameData.GetItem returns null

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildWithPlayer()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        return (bundle, bundle.Entities.GetPlayer(1));
    }

    [Fact]
    public async Task TryInspect_PublishesTheTemplatesLoreText_ForAnItemThatHasOne()
    {
        var (bundle, player) = await BuildWithPlayer();
        await bundle.Inventory.GiveItemAsync(1, LoreItemId, 1);
        var book = player.Inventory.Items.Single(i => i.TemplateId == LoreItemId);

        ItemInspected published = null;
        bundle.Events.Subscribe<ItemInspected>(e => published = e);

        Assert.True(bundle.InventoryCtl.TryInspect(player, book.Id));
        Assert.NotNull(published);
        Assert.Equal("Coven Ledger Page", published.ItemName);
        Assert.Equal(GameData.GetItem(LoreItemId).InspectText, published.Text);
    }

    [Fact]
    public async Task TryInspect_ReturnsFalseAndPublishesNothing_ForAnItemWithNoInspectText()
    {
        var (bundle, player) = await BuildWithPlayer();
        player.Inventory.Items.Add(new ItemInstance { Id = 12345, TemplateId = UnknownTemplateId, Count = 1 });

        var published = false;
        bundle.Events.Subscribe<ItemInspected>(_ => published = true);

        Assert.False(bundle.InventoryCtl.TryInspect(player, 12345));
        Assert.False(published);
    }

    [Fact]
    public async Task TryInspect_ReturnsFalse_ForAnItemInstanceNotInTheActorsInventory()
    {
        var (bundle, player) = await BuildWithPlayer();
        Assert.False(bundle.InventoryCtl.TryInspect(player, itemInstanceId: 999));
    }
}
