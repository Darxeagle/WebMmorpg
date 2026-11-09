/// <summary>One entry in an NPC's loot table, rolled independently of every other entry on death.</summary>
public record LootEntry(int TemplateId, double Chance, int MinCount = 1, int MaxCount = 1);
