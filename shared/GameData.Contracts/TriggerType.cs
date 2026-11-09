/// <summary>
/// Which broad family a <see cref="TriggerTemplate"/> row belongs to — the coarse label that used to be a
/// separate Sheet tab/table (HazardZones, WindZones, Triggers, Fixtures, Machinery, TrackSigns) before all
/// six were consolidated into one <c>Triggers</c> tab. Geometry mode (zone-polygon vs point+radius,
/// continuous enter/exit vs one-shot) isn't a separate column — it's implied per <see cref="TriggerSubType"/>,
/// since <see cref="Hazard"/> mixes zone-continuous effects (DamageOverTime/SlowMovement/WindZone) with
/// point-one-shot ones (SpawnAmbush/DamageBurst), and <see cref="Fixture"/> mixes click-only behaviors
/// (ShowLore/ToggleHazard) with a proximity one (Discover) — see <see cref="TriggerSubType"/>'s own doc
/// comment for the full per-value geometry table.
/// </summary>
public enum TriggerType
{
    /// <summary>Environmental effects — see <see cref="TriggerSubType.DamageOverTime"/>/<see cref="TriggerSubType.SlowMovement"/>/<see cref="TriggerSubType.WindZone"/>/<see cref="TriggerSubType.SpawnAmbush"/>/<see cref="TriggerSubType.DamageBurst"/>. Executed by HazardController, reacting to TriggerController's sweep events.</summary>
    Hazard,
    /// <summary>Pure geometry/proximity publishing with no built-in effect — see <see cref="TriggerSubType.ZoneEnter"/>/<see cref="TriggerSubType.PointEnter"/>/<see cref="TriggerSubType.ZoneTrigger"/>/<see cref="TriggerSubType.PointTrigger"/>. Nothing in this codebase consumes these events today; they exist as a building block for future content, the same "unconsumed but harmless" status the old TriggerFired event already had.</summary>
    Trigger,
    /// <summary>Player-facing interactables — see <see cref="TriggerSubType.ShowLore"/>/<see cref="TriggerSubType.ToggleHazard"/> (click-driven, via InteractableController) and <see cref="TriggerSubType.Discover"/> (proximity-driven, via QuestController).</summary>
    Fixture,
}
