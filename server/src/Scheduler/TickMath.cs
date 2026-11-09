using System;

/// <summary>Converts a millisecond duration to a tick count for <see cref="TickScheduler"/>.</summary>
public static class TickMath
{
    /// <summary>
    /// Ceiling-rounds so a scheduled event never resolves in less wall-clock time than
    /// <paramref name="durationMs"/> asked for, and always at least 1 tick so a rescheduled action
    /// never re-fires within the same <see cref="TickScheduler.FireDue"/> pass.
    /// </summary>
    public static long ToTicks(long durationMs, long tickLengthMs) =>
        Math.Max(1, (long)Math.Ceiling((double)durationMs / tickLengthMs));
}
