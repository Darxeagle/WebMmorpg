using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

/// <summary>
/// A hero on Auto-battle with nobody connected earns loot (and quest progress) all the time, and every change fires its own fire-and-forget
/// <see cref="PlayerService.PersistInventoryAsync"/> / <see cref="PlayerService.PersistQuestsAsync"/> / <see cref="PlayerService.PersistSkillsAsync"/>.
/// Those replace the hero's rows wholesale, so two of them overlapping used to load the same old rows and the second one deleted what the first had
/// already deleted: <see cref="DbUpdateConcurrencyException"/>, the whole save rolled back, and the database kept an OLDER snapshot until the next change.
/// The saves of one hero now never overlap and the database ends up holding the last snapshot handed in.
/// </summary>
public class PlayerServicePersistRaceTests
{
    /// <summary>Makes every save yield for a moment, as a real database does, so that calls made back to back really overlap (the in-memory provider otherwise finishes each save inside the call).</summary>
    private sealed class SlowSaves : SaveChangesInterceptor
    {
        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, System.Threading.CancellationToken cancellationToken = default)
        {
            await Task.Delay(15, cancellationToken);
            return result;
        }
    }

    private sealed class ErrorLog : ILogger<PlayerService>
    {
        public readonly ConcurrentQueue<string> Errors = new();
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (logLevel >= LogLevel.Error)
                Errors.Enqueue(formatter(state, exception) + (exception == null ? "" : ": " + exception.Message));
        }
    }

    private sealed class Rig
    {
        public required IServiceProvider Provider { get; init; }
        public required PlayerService Players { get; init; }
        public required ErrorLog Log { get; init; }
        public required int CharacterId { get; init; }

        public async Task<T> Read<T>(Func<GameDbContext, Task<T>> read)
        {
            using var scope = Provider.CreateScope();
            return await read(scope.ServiceProvider.GetRequiredService<GameDbContext>());
        }
    }

    private static async Task<Rig> BuildAsync()
    {
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName).AddInterceptors(new SlowSaves()));
        var provider = services.BuildServiceProvider();

        int characterId;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var character = new Character { AccountId = 1, Name = "Racer", Level = 1, X = 400, Y = 300, Z = 0 };
            db.Characters.Add(character);
            await db.SaveChangesAsync();
            characterId = character.Id;
        }

        var events = new GameEventBus();
        var log = new ErrorLog();
        var players = new PlayerService(provider.GetRequiredService<IServiceScopeFactory>(), events, log, new LevelingConfig(),
            new EntityRegistry(new SpatialGridController(new SpatialGridOptions(), events)));
        return new Rig { Provider = provider, Players = players, Log = log, CharacterId = characterId };
    }

    /// <summary>Snapshot number <paramref name="n"/> of a hero's bag: n + 1 items, so every snapshot differs from the one before in what it holds.</summary>
    private static List<ItemInstance> Bag(int n) =>
        Enumerable.Range(0, n + 1).Select(i => new ItemInstance { Id = i + 1, TemplateId = 100 + i, Count = n + 1, Slot = i == 0 ? EquipSlot.Weapon : null }).ToList();

    private static (int InstanceId, int TemplateId, int Count, int? Slot)[] Rows(IEnumerable<CharacterItem> items) =>
        items.OrderBy(i => i.InstanceId).Select(i => (i.InstanceId, i.TemplateId, i.Count, i.Slot)).ToArray();

    [Fact]
    public async Task OverlappingInventorySaves_NeverFail_AndTheLastSnapshotIsWhatIsStored()
    {
        var rig = await BuildAsync();

        // What the tick thread does on a burst of loot: one fire-and-forget save per change, none awaited before the next.
        var saves = Enumerable.Range(0, 25).Select(n => rig.Players.PersistInventoryAsync(rig.CharacterId, Bag(n))).ToList();
        await Task.WhenAll(saves);

        Assert.Empty(rig.Log.Errors);
        var stored = await rig.Read(db => db.CharacterItems.Where(i => i.CharacterId == rig.CharacterId).ToListAsync());
        Assert.Equal(Rows(Bag(24).Select(i => new CharacterItem { InstanceId = i.Id, TemplateId = i.TemplateId, Count = i.Count, Slot = i.Slot.HasValue ? (int)i.Slot.Value : null })), Rows(stored));
    }

    [Fact]
    public async Task AnAwaitedInventorySave_HasWrittenAtLeastItsOwnSnapshot_WhenItReturns()
    {
        var rig = await BuildAsync();

        // The despawn flush awaits its save; two flushes (or a flush and a loot event) in a row must each find their own bag in the database afterwards.
        var burst = Enumerable.Range(0, 6).Select(n => rig.Players.PersistInventoryAsync(rig.CharacterId, Bag(n))).ToList();
        await rig.Players.PersistInventoryAsync(rig.CharacterId, Bag(7));

        var stored = await rig.Read(db => db.CharacterItems.Where(i => i.CharacterId == rig.CharacterId).ToListAsync());
        Assert.Equal(8, stored.Count);
        Assert.Empty(rig.Log.Errors);
        await Task.WhenAll(burst); // the superseded calls come back too
    }

    [Fact]
    public async Task OverlappingQuestSaves_NeverFail_AndTheLastSnapshotIsWhatIsStored()
    {
        var rig = await BuildAsync();

        Dictionary<int, QuestProgress> Quests(int n) =>
            Enumerable.Range(0, n + 1).ToDictionary(q => 500 + q, q => new QuestProgress { State = QuestState.Active, Progress = n });

        var saves = Enumerable.Range(0, 25).Select(n => rig.Players.PersistQuestsAsync(rig.CharacterId, Quests(n))).ToList();
        await Task.WhenAll(saves);

        Assert.Empty(rig.Log.Errors);
        var stored = await rig.Read(db => db.CharacterQuests.Where(q => q.CharacterId == rig.CharacterId).ToListAsync());
        Assert.Equal(25, stored.Count);
        Assert.All(stored, q => Assert.Equal(24, q.ToProgress().Progress));
    }

    [Fact]
    public async Task OverlappingSkillSaves_NeverFail_AndTheLastSnapshotIsWhatIsStored()
    {
        var rig = await BuildAsync();

        var saves = Enumerable.Range(0, 25).Select(n => rig.Players.PersistSkillsAsync(rig.CharacterId, Enumerable.Range(0, n + 1).Select(s => 900 + s).ToList())).ToList();
        await Task.WhenAll(saves);

        Assert.Empty(rig.Log.Errors);
        var stored = await rig.Read(db => db.CharacterSkills.Where(s => s.CharacterId == rig.CharacterId).ToListAsync());
        Assert.Equal(Enumerable.Range(900, 25), stored.Select(s => s.SkillTemplateId).OrderBy(id => id));
    }

    [Fact]
    public async Task TheThreeSavesOfOneHero_RunTogether_WithoutTouchingEachOther()
    {
        var rig = await BuildAsync();

        // The inventory, quest and skill saves use different tables, so a burst of one kind never makes another kind wait for it or fail.
        var all = new List<Task>();
        for (var n = 0; n < 10; n++)
        {
            all.Add(rig.Players.PersistInventoryAsync(rig.CharacterId, Bag(n)));
            all.Add(rig.Players.PersistQuestsAsync(rig.CharacterId, new Dictionary<int, QuestProgress> { [600 + n] = new QuestProgress { State = QuestState.Active, Progress = n } }));
            all.Add(rig.Players.PersistSkillsAsync(rig.CharacterId, new List<int> { 700 + n }));
        }
        await Task.WhenAll(all);

        Assert.Empty(rig.Log.Errors);
        Assert.Equal(10, (await rig.Read(db => db.CharacterItems.Where(i => i.CharacterId == rig.CharacterId).ToListAsync())).Count);
        Assert.Equal(new[] { 609 }, (await rig.Read(db => db.CharacterQuests.Where(q => q.CharacterId == rig.CharacterId).ToListAsync())).Select(q => q.QuestId).ToArray());
        Assert.Equal(new[] { 709 }, (await rig.Read(db => db.CharacterSkills.Where(s => s.CharacterId == rig.CharacterId).ToListAsync())).Select(s => s.SkillTemplateId).ToArray());
    }
}
