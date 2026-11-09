/// <summary>Static definition of an item type — mirrors <see cref="NpcTemplate"/>'s role for monsters. <see cref="EquipSlot"/> is null for items that can't be equipped (e.g. potions). <see cref="Price"/> is what a Merchant NPC sells it to players for (and what a player selling it back is offered half of); 0 means not sellable/buyable at a merchant (the merchant's buy-from-worker offer is derived from this in code, not a separate field). <see cref="MerchantStock"/> is how many units *every* Merchant NPC is seeded with at spawn (on top of whatever it accrues from workers/player sales, plus any NpcTemplate-specific extra stock — see <see cref="MerchantStockEntry"/>); 0 means it starts with none and only ever gets it via delivery/player sales/that per-merchant extra. <see cref="InspectText"/> is shown when a player inspects the item (see InventoryController.TryInspect) — null/blank for most items; set it for a quest/lore item that should read as discovered/examined rather than an inert Collect-objective counter. Authored in the "WebrpgConfig" Google Sheet's Items tab, synced to <c>Data/config/items.json</c> by the GameDataSync tool.
/// <paramref name="Image"/>/<paramref name="ImageLink"/>/<paramref name="BlobLink"/>/<paramref name="RingLink"/>
/// are the item-icon art pipeline's own asset paths (see art/scripts/gen_item_batch.py + finalize_item_asset.py),
/// sitting right after Name in the Sheet — same position/column-naming convention as NpcTemplate's identical
/// four fields (see that type's own doc comment for the full Drive-upload/art-cache rewrite explanation).
/// <see cref="ImageLink"/> is the 64px cropped icon; <see cref="BlobLink"/> is the dilated-silhouette outline
/// sprite (hover/rarity glow); <see cref="RingLink"/> is unused for items today (no inventory-slot "selection"
/// concept yet) but kept for column-naming symmetry with Npcs/ResourceNodes. All four null until that item's
/// art is generated. <see cref="Params"/> (Sheet col M, JSON) makes the item usable from the bag — null = not usable; see <see cref="ItemParams"/>.
/// <paramref name="Icon"/> (Sheet col N, last column) is the key of the item's inventory icon image: a snake_case id (<c>[a-z0-9_]+</c>), the
/// clients load <c>/icons/&lt;Icon&gt;.png</c> (the files live in <c>shared/icons</c>, spec in <c>docs/ICONS.md</c>). Unlike the four art
/// links above it is not a Drive/art-cache path, so one icon file may serve several items and a file may be dropped in at any time. null = the
/// blank = <see cref="IconKey"/> falls back to the snake_case of the name. LocationSync <c>build</c> fills a blank one of a location item with <c>&lt;local id&gt;_&lt;snake_case name&gt;</c>, the artist's file name (<c>1_health_potion</c>).
/// <paramref name="StopsAutoBattle"/> is false for almost every item: when one with it set lands in the bag of a hero whose Auto-battle is on, Auto-battle stops with the reason "found" (see AutoBattleController) - "a find ends the fight". It is a field of the row itself, not of <see cref="Params"/>, because a non-null <see cref="Params"/> makes an item usable from the bag. Omitted from the JSON while false.</summary>
public record ItemTemplate(int TemplateId, string Name,
    string Image = null, string ImageLink = null, string BlobLink = null, string RingLink = null,
    bool Stackable = false, int MaxStack = 1, EquipSlot? EquipSlot = null, int Price = 0, int MerchantStock = 0, string InspectText = null,
    ItemParams Params = null, string Icon = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)] bool StopsAutoBattle = false)
{
    /// <summary>The icon key every packet sends: <see cref="Icon"/>, or the snake_case of <see cref="Name"/> when none is authored. Not part of the JSON (it is derived).</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string IconKey => string.IsNullOrWhiteSpace(Icon) ? DefaultIconKey(Name) : Icon;

    /// <summary>Lower-case, apostrophes dropped, every other run of non-alphanumerics collapsed to one underscore: "Field Hand's Pitchfork" -> "field_hands_pitchfork". Null for a blank name.</summary>
    public static string DefaultIconKey(string name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;
        var sb = new System.Text.StringBuilder();
        foreach (var ch in name.ToLowerInvariant())
        {
            if (ch == '\'' || ch == '’') continue;
            if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) sb.Append(ch);
            else if (sb.Length > 0 && sb[sb.Length - 1] != '_') sb.Append('_');
        }
        var key = sb.ToString().Trim('_');
        return key.Length == 0 ? null : key;
    }
}
