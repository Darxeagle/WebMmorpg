/// <summary>
/// Equip-stat bonuses for an item that can be worn/wielded, keyed by the same TemplateId as the matching
/// <see cref="ItemTemplate"/>. <paramref name="Stats"/> is the same shared BattleSystem <see cref="Stats"/>
/// struct NPCs/players already carry into combat (<see cref="CombatController.ResolveEffectiveStats"/> sums
/// every equipped item's <see cref="Stats"/> via its own <c>+</c> operator) — e.g. <c>AttackDamage</c>/
/// <c>Armor</c> replace the old flat AttackBonus/DefenseBonus fields, <c>AttackSpeed</c> replaces the old
/// AttackSpeedBonus. Authored as a single JSON blob cell in the "WebrpgConfig" Google Sheet's Equipment tab
/// (mirroring how <see cref="NpcTemplate.Stats"/> is authored), so any BattleSystem stat can be put on a
/// weapon/armor without a matching column ever needing to exist.
/// <paramref name="IsRanged"/>/<paramref name="AttackRange"/> stay dedicated fields rather than folding into
/// <paramref name="Stats"/> — they're weapon attack-BEHAVIOR flags read by <see cref="CombatController.ResolveAttackProfile"/>,
/// not numeric combat stats, the same split <see cref="NpcParams"/> already keeps its own <c>IsRanged</c>/
/// <c>AttackRange</c> outside <see cref="NpcStats"/>. Only matter for a weapon-slot item; default to melee/
/// "use CombatConfig.AttackRange" so existing weapons need no data changes.
/// Authored in the "WebrpgConfig" Google Sheet's Equipment tab, synced to
/// <c>Data/config/equipment.json</c> by the GameDataSync tool.
/// </summary>
public record EquipmentTemplate(int TemplateId, Stats Stats, bool IsRanged = false, double AttackRange = 0);
