using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// <see cref="PlayerService"/> persists off the tick thread (fire-and-forget DB writes), while the tick thread keeps
/// mutating the very inventory list / quest table it reads from — and an orphaned actor (see <see cref="PlayerActor.Orphaned"/>)
/// earns items and quest progress at a steady rate with nobody connected. The payloads handed to the persist methods are therefore
/// SNAPSHOTS taken on the tick thread (<see cref="PlayerService.SnapshotInventory"/>/<see cref="PlayerService.SnapshotQuests"/>),
/// never the live collections — enumerating a live <see cref="List{T}"/>/<see cref="Dictionary{TKey,TValue}"/> that another thread
/// is changing throws "Collection was modified" (or silently reads a torn state).
/// </summary>
public class PlayerServiceSnapshotTests
{
    private static PlayerActor Player() => new() { Id = 1, CharacterId = 1 };

    [Fact]
    public void SnapshotInventory_IsAnIndependentCopy_OfTheListAndOfEveryItem()
    {
        var player = Player();
        var sword = new ItemInstance { Id = 10, TemplateId = 3, Count = 1, Slot = EquipSlot.Weapon };
        player.Inventory.Items.Add(sword);
        player.Inventory.Items.Add(new ItemInstance { Id = 11, TemplateId = 1, Count = 5 });

        var snapshot = PlayerService.SnapshotInventory(player);

        // The live inventory moves on after the event that took the snapshot...
        player.Inventory.Items.Add(new ItemInstance { Id = 12, TemplateId = 2, Count = 1 });
        player.Inventory.Items.RemoveAll(i => i.Id == 11);
        sword.Count = 99;
        sword.Slot = null;

        // ...the snapshot is exactly what the event saw.
        Assert.Equal(new[] { 10, 11 }, snapshot.Select(i => i.Id).ToArray());
        Assert.Equal(1, snapshot[0].Count);
        Assert.Equal(EquipSlot.Weapon, snapshot[0].Slot);
        Assert.Equal(5, snapshot[1].Count);
        Assert.NotSame(sword, snapshot[0]);
    }

    [Fact]
    public void SnapshotQuests_IsAnIndependentCopy_IncludingTheProgressObjects()
    {
        var player = Player();
        var talk = new QuestProgress { State = QuestState.Active, Progress = 1, InteractedNpcIds = new HashSet<int> { 5 } };
        player.Quests[7] = talk;

        var snapshot = PlayerService.SnapshotQuests(player);

        player.Quests[8] = new QuestProgress { State = QuestState.Active };
        talk.Progress = 4;
        talk.State = QuestState.Completed;
        talk.InteractedNpcIds.Add(6);

        Assert.Equal(new[] { 7 }, snapshot.Keys.ToArray());
        Assert.Equal(QuestState.Active, snapshot[7].State);
        Assert.Equal(1, snapshot[7].Progress);
        Assert.Equal(new[] { 5 }, snapshot[7].InteractedNpcIds.ToArray());
    }

    [Fact]
    public async Task Snapshots_CanBeEnumeratedOnAnotherThread_WhileTheTickThreadKeepsMutatingTheLiveState()
    {
        var player = Player();
        for (var i = 0; i < 20; i++) player.Inventory.Items.Add(new ItemInstance { Id = i, TemplateId = 1, Count = 1 });
        for (var q = 0; q < 20; q++) player.Quests[q] = new QuestProgress { State = QuestState.Active, Progress = q };

        // What an event handler does on the tick thread (snapshot, then hand the copy to a background writer) interleaved with the
        // tick thread carrying on mutating the live collections — with the live ones handed over this throws within a few rounds.
        for (var round = 0; round < 500; round++)
        {
            var items = PlayerService.SnapshotInventory(player);
            var quests = PlayerService.SnapshotQuests(player);
            var writer = Task.Run(() =>
            {
                var total = 0;
                foreach (var item in items) total += item.Count;
                foreach (var (questId, progress) in quests) total += questId + progress.Progress;
                return total;
            });

            player.Inventory.Items.Add(new ItemInstance { Id = 1000 + round, TemplateId = 2, Count = 1 });
            if (round % 3 == 0) player.Inventory.Items.RemoveAt(0);
            player.Quests[100 + round] = new QuestProgress { State = QuestState.Active };
            if (round % 4 == 0) player.Quests.Remove(round % 20);

            await writer; // would rethrow "Collection was modified" from the background enumeration
        }
    }
}
