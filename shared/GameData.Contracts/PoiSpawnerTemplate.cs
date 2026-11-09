/// <summary>
/// Static definition of one map "point of interest" camp — which zone, which mechanic, and that
/// mechanic's tuning numbers. Authored in the "WebrpgConfig" Google Sheet's PointsOfInterest tab, synced
/// to <c>Data/config/poispawners.json</c> by the GameDataSync tool, and consumed by
/// PoiSpawnerController.SpawnPointsOfInterest (dispatches on <see cref="Kind"/> to
/// SpawnWaveCamp/SpawnPackAmbush/SpawnGuardedBoss). Only <see cref="Params"/>' fields relevant to
/// <see cref="Kind"/> are meaningful for a given row — the rest are left at their default, the same
/// "irrelevant fields stay at their default" convention <see cref="NpcTemplate"/> already uses for its
/// Job-only fields.
/// </summary>
/// <param name="Params">
/// Anything beyond Id/Location/ZoneName/Kind/TemplateId — kept out of dedicated columns since only a
/// handful of <see cref="PoiSpawnerKind"/>s need any given field. A row that leaves its Sheet
/// <c>Params</c> cell blank normalizes to <c>new PoiSpawnerParams()</c> (every field at its own default)
/// rather than null, so no consumer needs a null-check — see <c>PoiSpawnerParams</c> for which Kind reads
/// which field.
/// </param>
public record PoiSpawnerTemplate(int Id, string LocationMapId, string ZoneName, PoiSpawnerKind Kind,
    int TemplateId, PoiSpawnerParams Params = null)
{
    public PoiSpawnerParams Params { get; init; } = Params ?? new PoiSpawnerParams();
}
