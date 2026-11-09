/// <summary>
/// The world's current tick, readable by Gameplay controllers so they can convert a duration (via
/// <see cref="TickMath"/>) into an absolute target tick to hand to <see cref="TickScheduler.Schedule"/>.
/// Advanced only by <see cref="GameLoop"/>.
/// </summary>
public class TickClock
{
    public long TickLengthMs { get; }
    public long CurrentTick { get; set; }

    public TickClock(long tickLengthMs)
    {
        TickLengthMs = tickLengthMs;
    }
}
