using System;
using System.Collections.Generic;
using System.Threading.Tasks;

/// <summary>
/// Runs writes of "the whole current state of X" one at a time per key, newest wins: while a write for a key is running, the writes asked for
/// meanwhile are not queued one by one but replaced, so only the NEWEST of them runs after it. A write here is a full snapshot that replaces what the
/// database holds, so an older snapshot that was never written is simply superseded by the newer one, and the database always ends up holding the last
/// snapshot handed in, never an older one that finished late. Writes for different keys run at the same time.
/// <para>
/// <see cref="Write"/> never waits for the database (it takes a short lock and starts the work on the thread pool), so the tick thread can call it for every
/// change. The returned task completes when a write at least as new as the one asked for has finished: a caller that awaits it (the flush on the way out)
/// finds its own snapshot or a newer one stored. The write must not throw (the lane would carry on, but the callers' task would fault); the persists in
/// <see cref="PlayerService"/> log and swallow their own failures.
/// </para>
/// One instance serves one kind of write: two kinds sharing a queue would supersede each other.
/// </summary>
public sealed class LatestWriteQueue<TKey> where TKey : notnull
{
    /// <summary>A key with a write running: the newest write asked for since (null when none) and the one task all the callers it replaced wait on.</summary>
    private sealed class Lane
    {
        public Func<Task>? Next;
        public TaskCompletionSource? NextDone;
    }

    private readonly object _gate = new();
    private readonly Dictionary<TKey, Lane> _running = new();

    /// <summary>Asks for <paramref name="write"/> (it holds its own snapshot) to be run for <paramref name="key"/>: now if none is running for that key, otherwise right after the running one, unless a newer one replaces it first.</summary>
    public Task Write(TKey key, Func<Task> write)
    {
        lock (_gate)
        {
            if (_running.TryGetValue(key, out var lane))
            {
                lane.Next = write;
                lane.NextDone ??= new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                return lane.NextDone.Task;
            }
            _running[key] = new Lane();
        }

        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _ = Task.Run(() => DrainAsync(key, write, done));
        return done.Task;
    }

    private async Task DrainAsync(TKey key, Func<Task> write, TaskCompletionSource done)
    {
        while (true)
        {
            Exception? failure = null;
            try { await write(); }
            catch (Exception ex) { failure = ex; }
            if (failure == null) done.SetResult(); else done.SetException(failure);

            lock (_gate)
            {
                var lane = _running[key];
                if (lane.Next == null)
                {
                    _running.Remove(key);
                    return;
                }
                write = lane.Next;
                done = lane.NextDone!;
                lane.Next = null;
                lane.NextDone = null;
            }
        }
    }
}
