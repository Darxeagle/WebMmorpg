/// <summary>
/// A working Civilian's job assignment and work-cycle tuning — presence of this object on
/// <see cref="NpcParams.Job"/> (null vs. non-null) replaces the old <c>Job != JobType.None</c> check;
/// a jobless Civilian (a quest-giver with no work loop) simply has no <see cref="JobParams"/> at all.
/// </summary>
/// <param name="WorkZone">
/// The exact map zone name (e.g. <c>"Outskirts Zone 0-0"</c>) this Civilian works — authored explicitly,
/// resolved by <see cref="NpcController.SpawnFlavorNpcs"/> via <c>MapData.GetZoneByName</c>/
/// <c>GetZoneCentroid</c> the same way <see cref="NpcParams.SpawnPoint"/> resolves a home point: throws at
/// startup if authored but the zone doesn't exist on this template's own map, rather than silently standing
/// the civilian somewhere wrong. Null (the default) means this Civilian has no work-zone wandering — either
/// a jobless quest-giver, or a job that works its own home spot directly (e.g. a Blacksmith, whose
/// <see cref="JobType"/> is worked in place — see <see cref="NpcController.SpawnCivilian"/>'s own doc comment).
/// </param>
public record JobParams(JobType Type = JobType.None,
    int WorkRadius = 150, long ScanMs = 800, int CyclesPerShift = 3,
    long RestMinMs = 8000, long RestMaxMs = 15000, string WorkZone = null);
