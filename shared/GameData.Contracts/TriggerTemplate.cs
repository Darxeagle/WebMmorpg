/// <summary>
/// Static definition of everything that used to live across six separate Sheet tabs/tables (HazardZones,
/// WindZones, Triggers, Fixtures, Machinery, TrackSigns) — one row shape, disambiguated by
/// <see cref="TriggerType"/>/<see cref="SubType"/> (see <see cref="TriggerSubType"/>'s own doc comment for
/// the full per-value geometry/behavior table). Authored in the "WebrpgConfig" Google Sheet's single
/// <c>Triggers</c> tab, synced to <c>Data/config/triggers.json</c> by the GameDataSync tool.
/// </summary>
/// <param name="ZoneName">
/// One shared column for both geometry shapes — resolved via <c>MapData.GetZoneByName</c> for zone-shaped
/// <see cref="SubType"/>s or <c>MapData.GetPointByName</c> for point-shaped ones (which lookup applies is
/// decided by <see cref="SubType"/>, same as every other geometry decision on this record).
/// </param>
/// <param name="Radius">Point-shaped <see cref="SubType"/>s only — ignored for zone-shaped ones and for the two click-only Fixture <see cref="SubType"/>s (<see cref="TriggerSubType.ShowLore"/>/<see cref="TriggerSubType.ToggleHazard"/>), which aren't swept at all.</param>
/// <param name="Value">The row's primary tunable, shape varying by <see cref="SubType"/> — see <see cref="TriggerSubType"/>'s table.</param>
/// <param name="Params">
/// Anything beyond <see cref="Value"/> — kept out of dedicated columns since only a handful of
/// <see cref="SubType"/>s need any given field, including the periodic/one-shot timing fields that used to
/// be dedicated columns themselves. A row that leaves its Sheet <c>Params</c> cell blank normalizes to
/// <c>new TriggerParams()</c> (every field at its own default) rather than null, so no consumer needs a
/// null-check — see <c>TriggerParams</c> for which <see cref="SubType"/> reads which field.
/// </param>
public record TriggerTemplate(int TemplateId, string Name, TriggerType TriggerType, TriggerSubType SubType,
    string LocationMapId, string ZoneName = null, double Radius = 0,
    string Value = null, TriggerParams Params = null)
{
    public TriggerParams Params { get; init; } = Params ?? new TriggerParams();
}
