using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Xunit;

/// <summary>The write queue behind <see cref="PlayerService"/>'s wholesale-replace saves: one write at a time per key, the newest waiting write wins, other keys unaffected. Driven by hand-opened gates, never by sleeping.</summary>
public class LatestWriteQueueTests
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);

    /// <summary>A write that records that it ran and stays "in the database" until the test opens it.</summary>
    private sealed class Gated
    {
        private readonly TaskCompletionSource _started = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _open = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool Ran => _started.Task.IsCompleted;
        public Task Started => _started.Task.WaitAsync(Patience);
        public void Open() => _open.TrySetResult();
        public Func<Task> Write(Action? whileRunning = null) => async () =>
        {
            _started.TrySetResult();
            whileRunning?.Invoke();
            await _open.Task;
        };
    }

    [Fact]
    public async Task WritesForOneKey_NeverOverlap()
    {
        var queue = new LatestWriteQueue<int>();
        var running = 0;
        var peak = 0;
        Func<Task> write = async () =>
        {
            var now = Interlocked.Increment(ref running);
            peak = Math.Max(peak, now);
            await Task.Delay(5);
            Interlocked.Decrement(ref running);
        };

        await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => queue.Write(1, write)));

        Assert.Equal(1, peak);
    }

    [Fact]
    public async Task WhileOneRuns_OnlyTheNewestOfTheWritesAskedForMeanwhileRunsAfterIt()
    {
        var queue = new LatestWriteQueue<int>();
        var first = new Gated();
        var ran = new List<string>();

        var t1 = queue.Write(1, first.Write(() => { lock (ran) ran.Add("first"); }));
        await first.Started;
        var t2 = queue.Write(1, () => { lock (ran) ran.Add("second"); return Task.CompletedTask; });
        var t3 = queue.Write(1, () => { lock (ran) ran.Add("third"); return Task.CompletedTask; });
        var t4 = queue.Write(1, () => { lock (ran) ran.Add("fourth"); return Task.CompletedTask; });

        Assert.False(t2.IsCompleted); // nothing superseded is told "done" before the write that covers it has finished
        first.Open();
        await Task.WhenAll(t1, t2, t3, t4).WaitAsync(Patience);

        Assert.Equal(new[] { "first", "fourth" }, ran);
    }

    [Fact]
    public async Task ACallerWhoseWriteWasSuperseded_IsToldDoneOnlyWhenTheNewerWriteHasFinished()
    {
        var queue = new LatestWriteQueue<int>();
        var first = new Gated();
        var newest = new Gated();

        var t1 = queue.Write(1, first.Write());
        await first.Started;
        var superseded = queue.Write(1, () => Task.CompletedTask);
        var latest = queue.Write(1, newest.Write());

        first.Open();
        await t1.WaitAsync(Patience);
        await newest.Started;
        Assert.False(superseded.IsCompleted);
        Assert.False(latest.IsCompleted);

        newest.Open();
        await Task.WhenAll(superseded, latest).WaitAsync(Patience);
    }

    [Fact]
    public async Task DifferentKeys_RunAtTheSameTime()
    {
        var queue = new LatestWriteQueue<int>();
        var one = new Gated();
        var two = new Gated();

        var t1 = queue.Write(1, one.Write());
        var t2 = queue.Write(2, two.Write());
        await Task.WhenAll(one.Started, two.Started); // both are inside their write while neither has finished

        one.Open();
        two.Open();
        await Task.WhenAll(t1, t2).WaitAsync(Patience);
    }

    [Fact]
    public async Task AWriteAskedForAfterTheLaneWentIdle_RunsAgainAndAKeyDoesNotStayBusy()
    {
        var queue = new LatestWriteQueue<int>();
        var runs = 0;
        Func<Task> write = () => { Interlocked.Increment(ref runs); return Task.CompletedTask; };

        await queue.Write(1, write).WaitAsync(Patience);
        await queue.Write(1, write).WaitAsync(Patience);

        Assert.Equal(2, runs);
    }

    [Fact]
    public async Task AThrowingWrite_FaultsItsCallers_ButDoesNotStallTheNextOne()
    {
        var queue = new LatestWriteQueue<int>();
        var first = new Gated();
        var firstWrite = first.Write();

        var t1 = queue.Write(1, async () => { await firstWrite(); throw new InvalidOperationException("boom"); });
        await first.Started;
        var t2 = queue.Write(1, () => Task.CompletedTask);

        first.Open();
        await Assert.ThrowsAsync<InvalidOperationException>(() => t1.WaitAsync(Patience));
        await t2.WaitAsync(Patience); // the newer write still ran
    }
}
