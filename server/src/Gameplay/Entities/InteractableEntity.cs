/// <summary>
/// A static, player-clickable world object at a fixed position — replaces the former separate
/// <c>FixtureEntity</c>/<c>MachineryEntity</c> (both were "static placement + approach-then-act" with only
/// their resolved behavior differing) now that both live as <see cref="TriggerType.Fixture"/> rows in the
/// same <see cref="TriggerTemplate"/> table, disambiguated by <see cref="TriggerTemplate.SubType"/>:
/// <see cref="TriggerSubType.ShowLore"/> (one-shot-gated lore reveal, old Fixture) or
/// <see cref="TriggerSubType.ToggleHazard"/> (always-interactable lever/valve, old Machinery).
/// <see cref="TriggerSubType.Discover"/> — the third Fixture SubType — never reaches this class: it's
/// proximity-driven via <see cref="TriggerController"/>'s sweep, not player-clicked, so it spawns no entity.
/// Implements <see cref="IGatherable"/> (zero-duration) so a player can approach-then-act against it via the
/// same generic <see cref="InteractMovementController"/> machinery gathering uses — see
/// <see cref="InteractableController"/>.
/// </summary>
public class InteractableEntity : IEntity, IGatherable
{
    public int Id { get; set; }
    /// <summary>Preserves the wire-visible split the client already knows (fixture vs machinery spawn/despawn packets) even though both are one C# type server-side now.</summary>
    public EntityType Type => Template.SubType == TriggerSubType.ToggleHazard ? EntityType.machinery : EntityType.fixture;
    public bool Destroyed { get; set; }
    public Position Position { get; set; }
    public string MapId { get; set; }
    public TriggerTemplate Template { get; init; }
    /// <summary>ShowLore's one-shot gate — harmless to set even for a repeatable (OneShot: false) row, since <see cref="CanInteract"/> only consults it when OneShot is true.</summary>
    public bool Interacted { get; set; }
    /// <summary>ToggleHazard's live state — unlike ShowLore's one-shot flag, this toggles back and forth forever.</summary>
    public bool Enabled { get; set; }

    public double InteractRange => 80.0; // same as every other player-world InteractRange (Merchant/Quest/ResourceNode)
    public long DurationMs => 0; // instant resolve — no channel to hold through
    public bool CanInteract => Template.SubType switch
    {
        // a lever/valve can always be flipped again — unlike a one-shot ShowLore, it never runs out
        TriggerSubType.ToggleHazard => !Destroyed,
        _ => !Destroyed && (!Template.Params.OneShot || !Interacted),
    };
}
