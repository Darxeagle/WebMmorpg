public class CharacterItem
{
    public int Id { get; set; }
    public int CharacterId { get; set; }
    /// <summary>Preserves <see cref="ItemInstance.Id"/> across a reload — that id is only meant to be unique within one character's own bag, so it's stored as a plain column rather than reused as the DB primary key.</summary>
    public int InstanceId { get; set; }
    public int TemplateId { get; set; }
    public int Count { get; set; }
    public int? Slot { get; set; }
}
