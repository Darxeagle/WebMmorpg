using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Regression coverage for the race condition that motivated GameLoop: before it existed, every
/// WebSocket connection's own async task called straight into Gameplay controllers, with only
/// per-collection ConcurrentDictionary atomicity protecting multi-step operations. This drives many
/// concurrent "connections" (real threads via Task.Run, not the inline test-mode Enqueue) issuing move
/// and attack commands against the same NPC at once, against a real background GameLoop tick thread.
/// </summary>
public class ConcurrencyTests
{
    [Fact]
    public async Task ConcurrentMoveAndAttackCommands_AgainstSameNpc_NoExceptionOrCorruption()
    {
        using var bundle = TestServices.Build(realTimeLoop: true);
        bundle.Npcs.Spawn(GameData.GetNpc(HearthData.AnyMonsterId), new Position(100, 100, 0)); // just needs some NPC to hammer with concurrent commands, placement doesn't matter

        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Characters.AttachOrCreateAsync(2);
        await Task.Delay(150); // let the real tick loop process the registration commands

        var npcId = bundle.Entities.Npcs.First().Id;

        var tasks = new List<Task>();
        for (var i = 0; i < 100; i++)
        {
            var playerId = (i % 2) + 1;
            var iter = i;
            tasks.Add(Task.Run(async () =>
            {
                if (iter % 3 == 0)
                    await bundle.Movement.HandleMoveRequestAsync(playerId, new Position(iter % 200, iter % 200, 0));
                else if (iter % 3 == 1)
                    await bundle.Combat.HandleAttackStartAsync(playerId, npcId);
                else
                    bundle.Combat.CancelAttack(playerId);
            }));
        }

        await Task.WhenAll(tasks);
        await Task.Delay(500); // let the tick loop drain everything and run any resulting cast resolutions

        // Surfaces any exception that escaped a tick (StopAsync awaits the background task and
        // rethrows anything other than the cancellation it itself requested).
        await bundle.Loop.StopAsync(CancellationToken.None);

        Assert.True(bundle.Combat.GetHp(1) is >= 0 and <= 100);
        Assert.NotNull(bundle.Movement.GetCurrentPosition(1));
        Assert.NotNull(bundle.Movement.GetCurrentPosition(2));
    }
}
