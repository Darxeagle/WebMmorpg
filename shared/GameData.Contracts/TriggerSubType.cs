/// <summary>
/// The exact behavior a <see cref="TriggerTemplate"/> row carries within its <see cref="TriggerType"/> —
/// also the sole source of the row's geometry mode (no separate column for it; see the per-value table
/// below, ported unchanged from each old table's own behavior before the HazardZones/WindZones/Triggers/
/// Fixtures/Machinery/TrackSigns consolidation into one <c>Triggers</c> Sheet tab).
/// </summary>
/// <remarks>
/// | SubType | TriggerType | Geometry | Swept by TriggerController? | Reacts | Value holds | Params fields used |
/// |---|---|---|---|---|---|---|
/// | DamageOverTime | Hazard | Zone, continuous enter/exit | yes | HazardController | damage/tick | TickMs, GraceMs |
/// | SlowMovement | Hazard | Zone, continuous | yes | HazardController | speed multiplier | — |
/// | WindZone | Hazard | Zone, continuous | yes | HazardController | force/tick | Direction, TickMs |
/// | SpawnAmbush | Hazard | Point+Radius, one-shot+cooldown | yes | HazardController | npcTemplateId | Count, CooldownMs |
/// | DamageBurst | Hazard | Point+Radius, one-shot+cooldown | yes | HazardController | flat damage | CooldownMs |
/// | ZoneEnter | Trigger | Zone, continuous enter/exit | yes | QuestController (EnterZone objective), ProgressionController (Discovery Log place) | XP paid on the first visit (int; blank/0 = none) | — |
/// | PointEnter | Trigger | Point+Radius, continuous | yes | QuestController (EnterZone objective), ProgressionController (Discovery Log place) | XP paid on the first visit (int; blank/0 = none) | — |
/// | ZoneTrigger | Trigger | Zone, one-shot+cooldown | yes | nothing today | — | CooldownMs |
/// | PointTrigger | Trigger | Point+Radius, one-shot+cooldown | yes | nothing today | — | CooldownMs |
/// | ShowLore | Fixture | none — click-interact only | no | InteractableController | lore text | OneShot |
/// | ToggleHazard | Fixture | none — click-interact only | no | InteractableController | linked Hazard row's TemplateId (string) | StartsEnabled |
/// | Discover | Fixture | Point+Radius, continuous, fires once per fresh entry | yes | QuestController | clue text | GroupId, PointOrder |
/// | BuffZone | Hazard | Zone, continuous enter/exit | yes | HazardController | — (unused) | EnterBuffId, ExitBuffId |
///
/// The one-shot SubTypes' cooldown (SpawnAmbush/DamageBurst/ZoneTrigger/PointTrigger) is read generically
/// by TriggerController straight off <c>row.Params.CooldownMs</c> regardless of whatever other fields that
/// row's own Params carries — 0/absent fires exactly once ever, >0 re-arms after that delay.
///
/// BuffZone is the general "apply a BattleSystem buff on entry, a possibly-different one (or none, meaning
/// just remove the entry one) on exit" mechanism — HazardController applies/removes via EffectsController
/// with an effectively-infinite duration it explicitly manages itself (never left to expire on its own),
/// same as SlowMovement already does for its own single hardcoded "hazard_slow" buff. SlowMovement stays
/// its own dedicated SubType rather than becoming "just" a BuffZone authoring Slow, because it alone needs
/// per-zone magnitude bookkeeping (most-restrictive-of-several-overlapping-zones wins) that a generic
/// enter/exit buff swap has no vocabulary for; BuffZone is for a future zone that wants an arbitrary
/// authored buff (any StatusEffect tag, or none) with no such recompute needed.
/// </remarks>
public enum TriggerSubType
{
    // TriggerType = Hazard
    DamageOverTime,
    SlowMovement,
    WindZone,
    SpawnAmbush,
    DamageBurst,

    // TriggerType = Trigger
    ZoneEnter,
    PointEnter,
    ZoneTrigger,
    PointTrigger,

    // TriggerType = Fixture
    ShowLore,
    Discover,
    ToggleHazard,

    // Appended, not inserted alongside its Hazard siblings above — server/src/Data/config/triggers.json
    // (and any test map's own JSON) serializes SubType as this enum's raw integer ordinal, not its name
    // (System.Text.Json's default enum handling, no JsonStringEnumConverter configured), so inserting a
    // new member anywhere but the end would silently reinterpret every already-authored row from that
    // point on as the wrong SubType. New members always go here.
    BuffZone,
}

public static class TriggerSubTypeExtensions
{
    /// <summary>
    /// Whether rows of this SubType are discoverable PLACES (ZoneEnter / PointEnter): the one definition shared by the EnterZone quest objective
    /// (<c>QuestController</c>) and the Discovery Log (<c>ProgressionController</c>). They are the same rows: a place is both something a quest
    /// can ask the player to enter and a log entry that pays its <see cref="TriggerTemplate.Value"/> as XP on the first visit.
    /// </summary>
    public static bool IsPlace(this TriggerSubType subType) => subType is TriggerSubType.ZoneEnter or TriggerSubType.PointEnter;
}
