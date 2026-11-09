using System;
using System.Collections.Concurrent;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

/// <summary>
/// Sole authoritative driver of world time and the single owner of all Gameplay mutations. Every write
/// that used to run directly on whichever WebSocket connection's thread happened to call in now goes
/// through <see cref="Enqueue"/> instead, so Gameplay is only ever touched from this one thread — the
/// old model's only protection was per-collection <c>ConcurrentDictionary</c> atomicity, which doesn't
/// cover multi-step invariants (e.g. <see cref="EntityRegistry.AddPlayer"/> touching both a dictionary
/// and a spatial-grid cell together).
///
/// Each tick, in order: (1) drain every command enqueued since the last tick, (2) advance
/// <see cref="TickClock.CurrentTick"/>, (3) fire every <see cref="TickScheduler"/> entry now due. There
/// is no bulk "iterate all entities" step — NPC AI/movement stays event-driven exactly as before.
/// </summary>
public class GameLoop : IHostedService, IDisposable
{
    public TickScheduler Scheduler { get; }
    public TickClock Clock { get; }

    private readonly ConcurrentQueue<Action> _commands = new();
    private readonly bool _manualMode;
    private readonly ILogger<GameLoop> _logger;
    private CancellationTokenSource _cts;
    private Task _runTask;

    /// <summary>Production constructor — ticks itself once <see cref="StartAsync"/> is called by the host.</summary>
    public GameLoop(TickClock clock, TickScheduler scheduler, ILogger<GameLoop> logger = null) : this(clock, scheduler, manualMode: false)
    {
        _logger = logger ?? NullLogger<GameLoop>.Instance;
    }

    private GameLoop(TickClock clock, TickScheduler scheduler, bool manualMode)
    {
        Clock = clock;
        Scheduler = scheduler;
        _manualMode = manualMode;
        _logger = NullLogger<GameLoop>.Instance;
    }

    /// <summary>
    /// Test-mode factory: no background thread. <see cref="Enqueue"/> runs its action inline and
    /// immediately instead of queuing it — there's no real thread contention within a single test.
    /// Use <see cref="Tick"/>/<see cref="AdvanceTicks"/> to deterministically fire anything genuinely
    /// scheduled for a future tick (movement arrival, cast resolution, NPC respawn/wander/aggro).
    /// </summary>
    public static GameLoop CreateManual(long tickLengthMs = 33) =>
        new(new TickClock(tickLengthMs), new TickScheduler(), manualMode: true);

    /// <summary>Queues work to run on the tick thread. Production commands from Services are one-way — callers don't get a result back, they find out via GameEventBus-published state changes, same as everything else on this thread.</summary>
    public void Enqueue(Action action)
    {
        if (_manualMode) { action(); return; }
        _commands.Enqueue(action);
    }

    /// <summary>Test-mode only: advances the clock by one tick — drains queued commands, then fires every scheduled entry now due.</summary>
    public void Tick()
    {
        DrainCommands();
        Clock.CurrentTick++;
        Scheduler.FireDue(Clock.CurrentTick);
    }

    public void AdvanceTicks(int count)
    {
        for (var i = 0; i < count; i++) Tick();
    }

    private void DrainCommands()
    {
        while (_commands.TryDequeue(out var action)) action();
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (_manualMode) return Task.CompletedTask;

        _cts = new CancellationTokenSource();
        _runTask = RunAsync(_cts.Token);
        return Task.CompletedTask;
    }

    private async Task RunAsync(CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(Clock.TickLengthMs));
        try
        {
            while (await timer.WaitForNextTickAsync(token))
            {
                // A single bad tick must never take the whole loop down with it — an unhandled
                // exception here would fault this fire-and-forget Task silently, and since nothing
                // observes it outside of shutdown, the timer loop would simply stop ticking forever
                // (the world "hangs": alive process, but nothing ever progresses again). Log and
                // move on to the next tick instead.
                try
                {
                    Tick();
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Unhandled exception in GameLoop tick {Tick} — skipping this tick", Clock.CurrentTick);
                }
            }
        }
        catch (OperationCanceledException)
        {
            // graceful shutdown via StopAsync
        }
    }

    public async Task StopAsync(CancellationToken cancellationToken)
    {
        if (_manualMode) return;

        _cts?.Cancel();
        if (_runTask != null)
        {
            try { await _runTask; } catch (OperationCanceledException) { }
        }
    }

    public void Dispose() => _cts?.Cancel();
}
