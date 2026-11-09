/// <summary>Which respawn/behavior mechanic a <see cref="PoiSpawnerTemplate"/> row wires up — see PoiSpawnerController's class doc comment for what each one does.</summary>
public enum PoiSpawnerKind
{
    WaveCamp = 0,
    PackAmbush = 1,
    GuardedBoss = 2,
    /// <summary>Ambient wildlife: <see cref="PoiSpawnerParams.Population"/> copies of <see cref="PoiSpawnerTemplate.TemplateId"/> scattered once across <see cref="PoiSpawnerTemplate.ZoneName"/>, each respawning independently on its own template timer (ordinary <c>NpcController.HandleDeath</c> behavior, same as a camp-less monster) — no shared roster/surge/pack mechanic. Every other <see cref="PoiSpawnerParams"/> field is unused for this kind.</summary>
    Scatter = 3
}
