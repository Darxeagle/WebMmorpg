using System.Linq;
using System.Threading.Tasks;
using Xunit;

public class InventoryServiceTests
{
    private static int Potion => HearthData.Item("Health Potion").TemplateId; // stackable consumable
    private static int Sword => HearthData.Item("Short Sword").TemplateId; // non-stackable Weapon-slot item

    [Fact]
    public async Task GiveItem_Stackable_StacksIntoOneEntry()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);

        await bundle.Inventory.GiveItemAsync(1, templateId: Potion, count: 3);
        await bundle.Inventory.GiveItemAsync(1, templateId: Potion, count: 2);

        var items = bundle.Inventory.GetItems(1);
        var stack = Assert.Single(items);
        Assert.Equal(5, stack.Count);
    }

    [Fact]
    public async Task GiveItem_NonStackable_CreatesSeparateEntries()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);

        await bundle.Inventory.GiveItemAsync(1, templateId: Sword, count: 1);
        await bundle.Inventory.GiveItemAsync(1, templateId: Sword, count: 1);

        var items = bundle.Inventory.GetItems(1);
        Assert.Equal(2, items.Count);
    }

    [Fact]
    public async Task EquipItem_MovesItIntoItsTemplateSlot()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: Sword, count: 1); // Short Sword -> Weapon

        var sword = bundle.Inventory.GetItems(1)[0];
        await bundle.Inventory.EquipItemAsync(1, sword.Id);

        Assert.Equal(EquipSlot.Weapon, bundle.Inventory.GetItems(1)[0].Slot);
    }

    [Fact]
    public async Task EquipItem_ReplacingExisting_ReturnsOldItemToBag()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: Sword, count: 1);
        await bundle.Inventory.GiveItemAsync(1, templateId: Sword, count: 1);

        var items = bundle.Inventory.GetItems(1);
        await bundle.Inventory.EquipItemAsync(1, items[0].Id);
        await bundle.Inventory.EquipItemAsync(1, items[1].Id);

        Assert.Null(items[0].Slot);
        Assert.Equal(EquipSlot.Weapon, items[1].Slot);
    }

    [Fact]
    public async Task UnequipItem_ReturnsItToBag()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: Sword, count: 1);
        var sword = bundle.Inventory.GetItems(1)[0];
        await bundle.Inventory.EquipItemAsync(1, sword.Id);

        await bundle.Inventory.UnequipItemAsync(1, EquipSlot.Weapon);

        Assert.Null(bundle.Inventory.GetItems(1)[0].Slot);
    }

    [Fact]
    public async Task GiveItem_UnknownCharacter_DoesNotThrow()
    {
        using var bundle = TestServices.Build();
        await bundle.Inventory.GiveItemAsync(999, templateId: Potion, count: 1);
        Assert.Null(bundle.Inventory.GetItems(999));
    }

    // BUGS.md: "InventoryController.AddItem never enforces ItemTemplate.MaxStack — a stack can grow
    // without bound." Remove the Skip once AddItem caps/splits at MaxStack.
    private const string MaxStackNotEnforced =
        "BUGS.md: 'InventoryController.AddItem never enforces ItemTemplate.MaxStack' — remove Skip once AddItem caps/splits stacks at MaxStack.";

    [Fact(Skip = MaxStackNotEnforced)]
    public async Task GiveItem_Stackable_AcrossTwoGrants_DoesNotExceedTemplatesMaxStack()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);

        // Health Potion has MaxStack: 99 in items.json.
        await bundle.Inventory.GiveItemAsync(1, templateId: Potion, count: 99);
        await bundle.Inventory.GiveItemAsync(1, templateId: Potion, count: 1);

        var items = bundle.Inventory.GetItems(1);
        // Expected (one reasonable design): the first stack caps at 99 and the extra unit spills into
        // a second stack, the same way a non-stackable item already gets a separate ItemInstance —
        // *not* a single stack silently exceeding what the template authors as its cap.
        Assert.True(items.All(i => i.Count <= 99), $"a single stack exceeded MaxStack: {string.Join(",", items.Select(i => i.Count))}");
    }

    [Fact(Skip = MaxStackNotEnforced)]
    public async Task GiveItem_Stackable_InOneGrant_DoesNotExceedTemplatesMaxStack()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);

        // A single grant larger than MaxStack (e.g. a player buying a large quantity from a merchant in
        // one MerchantController.TryBuy call, which only checks count>0 and affordability) hits the same
        // unbounded `existing.Count += count` / uncapped `new ItemInstance { Count = count }` path.
        await bundle.Inventory.GiveItemAsync(1, templateId: Potion, count: 250);

        var items = bundle.Inventory.GetItems(1);
        Assert.True(items.All(i => i.Count <= 99), $"a single stack exceeded MaxStack: {string.Join(",", items.Select(i => i.Count))}");
    }
}
