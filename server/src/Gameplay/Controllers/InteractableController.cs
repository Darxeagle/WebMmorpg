using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

/// <summary>
/// Owns click-driven world objects' lifecycle — placing every authored <see cref="TriggerType.Fixture"/>
/// row whose <see cref="TriggerTemplate.SubType"/> is <see cref="TriggerSubType.ShowLore"/> or
/// <see cref="TriggerSubType.ToggleHazard"/> at its named point (<see cref="SpawnDefaults"/>, called once
/// at startup — <see cref="TriggerSubType.Discover"/>, the third Fixture SubType, is proximity-driven via
/// <see cref="TriggerController"/>'s sweep instead and spawns no entity here) and resolving a player's
/// interaction against one (<see cref="TryInteract"/>) via the same generic approach-then-act
/// <see cref="InteractMovementController"/> machinery <see cref="GatherController"/> uses for resource
/// nodes — an interactable never actually channels (<see cref="InteractableEntity.DurationMs"/> is 0), it
/// resolves the instant the player is in range. Depends on <see cref="HazardController"/> for
/// <see cref="TriggerSubType.ToggleHazard"/>'s <see cref="HazardController.SetEnabled"/> call, the same real
/// coupling the old Machinery→HazardZone controllers had.
/// </summary>
public class InteractableController
{
    private readonly EntityRegistry _entities;
    private readonly InteractMovementController _interact;
    private readonly HazardController _hazards;
    private readonly GameEventBus _events;
    private readonly ILogger<InteractableController> _logger;

    public InteractableController(EntityRegistry entities, InteractMovementController interact, HazardController hazards, GameEventBus events, ILogger<InteractableController> logger = null)
    {
        _entities = entities;
        _interact = interact;
        _hazards = hazards;
        _events = events;
        _logger = logger ?? NullLogger<InteractableController>.Instance;
    }

    /// <summary>Places every authored click-driven row (see <see cref="SpawnInteractable"/>) at its named point. Call once at startup.</summary>
    public void SpawnDefaults()
    {
        foreach (var row in GameData.GetTriggers())
        {
            if (row.TriggerType != TriggerType.Fixture) continue;
            if (row.SubType is not (TriggerSubType.ShowLore or TriggerSubType.ToggleHazard)) continue; // Discover is proximity-driven, not placed here
            SpawnInteractable(row);
        }
    }

    /// <summary>One row's worth of placement — public so tests can drive a specific row directly without needing it registered in <see cref="GameData"/>, same testability convention every predecessor controller used. An unauthored point name is a no-op (logged, not thrown).</summary>
    public void SpawnInteractable(TriggerTemplate row)
    {
        var point = MapData.GetPointByName(row.LocationMapId, row.ZoneName);
        if (point == null)
        {
            _logger.LogWarning("Interactable {Name} (template {Id}): no point named '{PointName}' on map '{MapId}' — skipped", row.Name, row.TemplateId, row.ZoneName, row.LocationMapId);
            return;
        }

        var startsEnabled = row.SubType == TriggerSubType.ToggleHazard && row.Params.StartsEnabled;

        var entity = new InteractableEntity { Template = row, Position = point.Position, MapId = row.LocationMapId, Enabled = startsEnabled };
        _entities.AddInteractable(entity);

        // Pushes the lever's initial position onto its linked hazard's live state, so the hazard's runtime
        // state matches the lever from the moment the world loads rather than only once someone first
        // interacts with it.
        if (row.SubType == TriggerSubType.ToggleHazard)
            _hazards.SetEnabled(int.Parse(row.Value), startsEnabled);
    }

    /// <summary>Starts (or retargets) <paramref name="player"/>'s interaction with <paramref name="target"/> — approaches automatically if out of range, same as starting a gather. No-ops (no event, no state change) if the target is already exhausted (see <see cref="InteractableEntity.CanInteract"/>).</summary>
    public void TryInteract(PlayerActor player, InteractableEntity target) =>
        _interact.Start(player, target, OnInteracted);

    private void OnInteracted(IActor actor, IGatherable gathered)
    {
        var player = (PlayerActor)actor;
        var target = (InteractableEntity)gathered;

        switch (target.Template.SubType)
        {
            case TriggerSubType.ShowLore:
                target.Interacted = true; // harmless to set even for a repeatable row — CanInteract only consults it when OneShot is true
                _events.Publish(new InteractableLoreRevealed(player, target.Template.Name, target.Template.Value));
                break;

            case TriggerSubType.ToggleHazard:
                target.Enabled = !target.Enabled;
                _hazards.SetEnabled(int.Parse(target.Template.Value), target.Enabled);
                _events.Publish(new InteractableToggled(player, target));
                break;
        }
    }
}
