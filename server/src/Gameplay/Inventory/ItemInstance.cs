/// <summary>
/// One concrete item sitting in a character's inventory. <see cref="Id"/> is only unique within its
/// owner's own <see cref="InventoryState.Items"/> list (assigned by <see cref="InventoryController"/>
/// from that list, not from any global counter) — network packets always address an item in the context
/// of "my inventory", so cross-character uniqueness is never needed. <see cref="Slot"/> is null while the
/// item sits unequipped in the bag, and set to the slot it occupies once equipped.
/// </summary>
public class ItemInstance
{
    public int Id { get; set; }
    public int TemplateId { get; set; }
    public int Count { get; set; }
    public EquipSlot? Slot { get; set; }
}
