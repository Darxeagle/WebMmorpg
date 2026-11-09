/// <summary>
/// Per-player bookkeeping for passive HP regeneration (<see cref="HealthRegenController"/> is the only writer, plus the
/// event hook it installs that stamps <see cref="LastCombatTick"/>). Session-only; nothing here is persisted.
/// </summary>
public class HealthRegenState
{
    /// <summary>Tick of the last damage this player took or dealt (null = none this session). Regeneration starts only after a quiet spell since this tick.</summary>
    public long? LastCombatTick { get; set; }

    /// <summary>Fractional HP not yet applied (regen of 2% of a max HP that is not a multiple of 50 yields fractions per sweep).</summary>
    public double Carry { get; set; }

    /// <summary>HP regenerated since the last <see cref="ActorHealed"/> broadcast (batched so clients hear at most one per second).</summary>
    public int PendingBroadcast { get; set; }

    /// <summary>Tick of the last regeneration broadcast (null = none yet).</summary>
    public long? LastBroadcastTick { get; set; }
}
