/// <summary>
/// What using an item from the bag does (see <c>ItemUseController</c>) — the <c>Params</c> JSON column (Items sheet col M)
/// on <see cref="ItemTemplate"/>, null for an item that cannot be used. Only non-default fields are written when authored.
/// Today the only effect is a heal; a use consumes exactly one unit of the stack.
/// </summary>
/// <param name="HealHp">Flat HP restored (0 = none). Added to <see cref="HealPct"/>'s share.</param>
/// <param name="HealPct">Fraction of the user's max HP restored (0.25 = 25%; 0 = none).</param>
/// <param name="CooldownMs">After a use, items of the same <see cref="CooldownGroup"/> cannot be used for this long (0 = no cooldown). Session-only, like skill cooldowns.</param>
/// <param name="CooldownGroup">Items sharing a group share one cooldown (e.g. "potion", "food"). Required when <see cref="CooldownMs"/> is above 0.</param>
public record ItemParams(int HealHp = 0, double HealPct = 0, long CooldownMs = 0, string CooldownGroup = null);
