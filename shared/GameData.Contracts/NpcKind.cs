/// <summary>Broad category of NPC — determines which root behavior it spawns with (see NpcController.Spawn/SpawnCivilian).</summary>
public enum NpcKind
{
    Monster = 0,
    Civilian = 1,
    /// <summary>Neither huntable (HuntJobBehavior.Scan filters Kind != Monster) nor job-driven (NpcBehaviorController only
    /// assigns CivilianRoutineBehavior for Civilian) — a non-wandering Merchant simply stands at its spawn point forever.</summary>
    Merchant = 2,
    // 3 is deliberately unused: it was the map-to-map Teleporter kind, removed together with the teleport mechanic
    // (the game has one map). Never reuse the number — old persisted rows may still carry it.
    /// <summary>A stationary sentry — see <see cref="GuardBehavior"/> — that holds its post and fights back
    /// selectively (nearby Monster-kind NPCs, or Flagged/PK players) rather than wandering or working a job.
    /// Appended last (never renumber the existing values above — they're persisted as raw ints in
    /// Data/config/npcs.json and the WebrpgConfig Sheet).</summary>
    Guard = 4
}
