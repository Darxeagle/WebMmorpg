/// <summary>
/// Every field any <see cref="PoiSpawnerTemplate"/> row's Params might carry, across every
/// <see cref="PoiSpawnerKind"/> — one flat record with per-field defaults, kept out of dedicated
/// <see cref="PoiSpawnerTemplate"/> columns since only a handful of Kinds need any given field (see
/// <see cref="PoiSpawnerKind"/>'s doc comment for which Kind reads which field). Parsed once, at
/// Sheet-read time (<c>GameDataSync</c>'s <c>ReadPoiSpawners</c>) or when <c>GameData.Load</c> deserializes
/// <c>poispawners.json</c> — <see cref="PoiSpawnerTemplate.Params"/> holds this type directly, never a raw
/// JSON string, so no controller re-parses it on every read.
/// </summary>
public record PoiSpawnerParams(
    // GuardedBoss
    int BossTemplateId = 0, int GuardCount = 0, long GuardRespawnMs = 0,
    // WaveCamp (Population also doubles as Scatter's copy count)
    int Population = 0, int SurgeSize = 0, int KillsPerSurge = 0, long ReinforcementDelayMs = 0,
    // PackAmbush
    int PackSize = 0, long PackRespawnMs = 0, double AlertRadius = 0,
    // PackAmbush morale break: once the pack's living ratio drops to/below PackMoraleThreshold, every
    // surviving member flees the last attacker's position for PackBreakMs instead of fighting on.
    // PackMoraleThreshold = 0 (the default) leaves the pack fighting to the last member, unchanged.
    double PackMoraleThreshold = 0, long PackBreakMs = 0,
    // Scatter's own population's individual respawn delay, and GuardedBoss's own boss's respawn delay —
    // the same "how long until this one comes back" concept for the two Kinds whose monster/boss has no
    // shared roster of its own (unlike WaveCamp/PackAmbush, which already have ReinforcementDelayMs/
    // PackRespawnMs). Formerly NpcTemplate.RespawnMs — moved here since the same template can be scattered
    // at a different pace in a different location, and respawn timing is the spawner's call, not the
    // template's.
    long RespawnMs = 20000);
