using System;

/// <summary>
/// Wall-clock "now" as a Unix epoch millisecond timestamp — for client-facing absolute timestamps
/// (buff/cast/flag expiry, packet serverTime). Distinct from <see cref="TickClock.CurrentTick"/>,
/// which tracks simulation ticks, not wall-clock time.
/// </summary>
public static class WallClock
{
    /// <summary>Wire timestamps (buff/cast/flag expiry, packet serverTime): always the REAL clock, never <see cref="UtcNow"/>'s override, so a test that rolls the UTC day cannot skew a timer or a packet.</summary>
    public static long NowMs() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    /// <summary>
    /// The one source of "what day is it" (the UTC-day rule of repeatable quests and the bounty-board slate reads <c>DayIndex(WallClock.UtcNow())</c>
    /// and nothing else). Production never touches it; a test replaces it to roll the day over and MUST put it back with <see cref="Reset"/> in its
    /// own teardown (the test fixture <c>TestClock</c> does both) - the class that does so belongs to the non-parallel "GameData overlay tests"
    /// collection, so the fake clock cannot leak into a test running beside it. Call it like a method: <c>WallClock.UtcNow()</c>.
    /// </summary>
    public static Func<DateTimeOffset> UtcNow { get; set; } = RealUtcNow;

    private static DateTimeOffset RealUtcNow() => DateTimeOffset.UtcNow;

    /// <summary>Puts <see cref="UtcNow"/> back to the real clock (the test teardown).</summary>
    public static void Reset() => UtcNow = RealUtcNow;
}
