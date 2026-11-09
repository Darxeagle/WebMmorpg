/// <summary>
/// Static definition of a monster/civilian/merchant/guard type. <paramref name="Loot"/> defaults to
/// null (no drops) rather than forcing every call site to pass an empty array. <paramref name="InspectText"/>
/// is flavor text shown to the player (null = nothing shown) — mirrors <see cref="ItemTemplate.InspectText"/>,
/// not authored for every NPC (e.g. working Civilians have none). <paramref name="Image"/>/
/// <paramref name="ImageLink"/>/<paramref name="BlobLink"/>/<paramref name="RingLink"/> are the art token
/// pipeline's own asset paths (see the art pipeline scripts under <c>art/</c>). <paramref name="Image"/>
/// is a local filename reference only; <paramref name="ImageLink"/>/<paramref name="BlobLink"/>/<paramref name="RingLink"/>
/// are the ones the client actually loads (see PacketFactory.BuildSpawnPacket and CanvasView's NPC
/// rendering) — sprite/outline/selection layers respectively, null until that NPC's art is generated.
/// Authored in the "WebrpgConfig" Google Sheet's Npcs/NpcLoot/MerchantStock tabs as Drive-hosted links,
/// but GameDataSync downloads each into <c>shared/art-cache/</c> (content-addressed by Drive's own file
/// id) and rewrites these three fields to the resulting <c>/art-cache/&lt;fileId&gt;.png</c> path before
/// writing <c>Data/config/npcs.json</c> — so neither the server nor the client ever talks to Google Drive
/// at runtime, only this sync step does (mirrors how <c>shared/maps</c> already hands identical files to
/// both sides).
/// </summary>
/// <param name="Stats">
/// Combat numbers at Level 1 — the same shared BattleSystem <see cref="Stats"/> struct
/// <see cref="EquipmentTemplate.Stats"/> already uses (Health/AttackDamage/Armor/etc.), so any BattleSystem
/// stat can be authored on a monster without a bespoke type. A row that leaves its Sheet <c>Stats</c> cell
/// blank normalizes to <c>default(Stats)</c> (all-zero) rather than null.
/// </param>
/// <param name="StatsPerLevel">
/// Per-level growth, same <see cref="Stats"/> type as <paramref name="Stats"/> itself (any stat can grow,
/// not just a fixed HP/damage pair) — see <see cref="EffectiveStats"/> for how it's applied. All-zero
/// default means a template with no authored growth is level-independent.
/// </param>
/// <param name="Level">
/// This NPC's level — see <see cref="EffectiveStats"/> for how it scales <see cref="Stats"/> via
/// <see cref="StatsPerLevel"/>. Default 1 (no scaling) for every row that leaves it unauthored. Its own
/// dedicated Sheet/JSON column (right after <see cref="InspectText"/>) rather than living inside
/// <see cref="Params"/> — every template has exactly one level, unlike the rest of <see cref="NpcParams"/>
/// which only matters for some <see cref="NpcKind"/>/<see cref="JobType"/> combinations.
/// </param>
/// <param name="Params">
/// Everything else — wander/aggro tuning, <see cref="NpcKind"/>/<see cref="JobType"/> dispatch, work-cycle
/// timing, attack-profile overrides, and on-hit CC flags — see <see cref="NpcParams"/>. Note
/// <see cref="NpcTemplate"/> has no <c>RespawnMs</c> of its own: an ordinary camp-less NPC (Civilian/
/// Merchant/Guard) respawns on <c>NpcController</c>'s own fixed default, while a <see cref="PoiSpawnerKind.Scatter"/>/
/// <see cref="PoiSpawnerKind.GuardedBoss"/> row's monster/boss respawns on that row's own
/// <c>PoiSpawnerParams.RespawnMs</c> instead — respawn timing is the spawner's call, not the template's,
/// since the same template can be scattered at different paces in different locations. A row that leaves
/// its Sheet <c>Params</c> cell blank normalizes to <c>new NpcParams()</c> rather than null.
/// </param>
public record NpcTemplate(int TemplateId, string Name,
    string LocationMapId = GameMaps.Default, string InspectText = null,
    int Level = 1,
    string Image = null, string ImageLink = null, string BlobLink = null, string RingLink = null,
    LootEntry[] Loot = null,
    MerchantStockEntry[] MerchantStock = null,
    Stats Stats = default,
    Stats StatsPerLevel = default,
    NpcParams Params = null)
{
    public NpcParams Params { get; init; } = Params ?? new NpcParams();

    /// <summary>
    /// <see cref="Stats"/> scaled by <see cref="StatsPerLevel"/> for <see cref="Level"/> levels above 1 —
    /// <c>Stats + StatsPerLevel * (Level - 1)</c>, reusing the shared <see cref="global::Stats"/> struct's own
    /// <c>+</c>/<c>*</c> operators. A no-op (returns <see cref="Stats"/> unchanged) at Level 1, so every
    /// template that leaves <see cref="Level"/>/<see cref="StatsPerLevel"/> unauthored behaves exactly as
    /// before this field existed.
    /// </summary>
    public Stats EffectiveStats => Level <= 1 ? Stats : Stats + StatsPerLevel * (Level - 1);
}
