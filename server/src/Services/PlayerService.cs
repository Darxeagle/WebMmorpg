using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

/// <summary>The facts about one hero that a message about its time away is built from (<see cref="PlayerService.GetAwayFactsOfAccountAsync"/>). <see cref="Log"/> is null when the hero has no away log; <see cref="FightingNow"/> is the live check made at the moment of asking.</summary>
public sealed record AwayFacts(int CharacterId, string HeroName, int Level, AwayLog? Log, bool FightingNow);

/// <summary>
/// Owns everything that talks to the <c>Character</c> DB row for a player. <see cref="PlayerActor"/>
/// itself is pure in-memory state — it has no idea the database exists. This service loads a fresh
/// actor when a character becomes active (<see cref="LoadAsync"/>), and persists its state back as it changes,
/// entirely event-driven and independent of any connection (an orphaned actor — see
/// <see cref="PlayerActor.Orphaned"/> — earns and saves exactly like a connected one): position on
/// <see cref="ActorMoveStopped"/>/<see cref="ActorRespawned"/>, gold, exp/level, inventory and quests on their own
/// change events; Discovery Log places and achievements (<see cref="CharacterMilestone"/>) are APPENDED one row at a time on
/// <see cref="PlayerDiscovered"/>/<see cref="AchievementUnlocked"/> and are never part of the flush. The away log of an orphan (<see cref="AwayLog"/>) is saved from its own
/// <see cref="AwayLogChanged"/> events, never by the flush (the actor is gone by the time a stopped orphan is flushed), cleared by <see cref="ClearAwayLogAsync"/> when a connection next reaches the hero, and
/// read back with the live state of the hero by <see cref="GetAwayFactsOfAccountAsync"/>. When the actor leaves the world (<see cref="ActorDespawned"/>) the whole lot is flushed once more
/// (<see cref="FlushAsync"/>) — the single owner of "save everything on the way out". Every payload handed to the
/// async persist methods is a SNAPSHOT built on the tick thread (<see cref="SnapshotInventory"/>/<see cref="SnapshotQuests"/>),
/// because the writes run off it and the live collections keep changing under them. The wholesale-replace saves of one hero (inventory, quests, skills)
/// never overlap and only the newest snapshot waiting is written (<see cref="LatestWriteQueue{TKey}"/>), so the database never ends up with an older one.
/// </summary>
public class PlayerService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<PlayerService> _logger;
    private readonly LevelingConfig _leveling;
    private readonly EntityRegistry _entities;
    private readonly WorldConfig _world;

    /// <summary>Away-log writes (save and clear) run one after the other, in the order they were asked for: a late save of an old log must never land after the clear that closed it.</summary>
    private readonly object _awayWritesGate = new();
    private Task _awayWrites = Task.CompletedTask;

    /// <summary>The wholesale-replace saves (inventory, quests, skills) of one hero never run at the same time and only the newest snapshot waiting runs: two of them overlapping both loaded the same old rows and the second failed deleting what the first had deleted. One queue per table, since a queue supersedes whatever is waiting in it.</summary>
    private readonly LatestWriteQueue<int> _inventoryWrites = new();
    private readonly LatestWriteQueue<int> _questWrites = new();
    private readonly LatestWriteQueue<int> _skillWrites = new();

    public PlayerService(IServiceScopeFactory scopeFactory, GameEventBus events, ILogger<PlayerService> logger, LevelingConfig leveling, EntityRegistry entities, WorldConfig world = null)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;
        _leveling = leveling;
        _entities = entities;
        _world = world ?? new WorldConfig();
        events.Subscribe<ActorMoveStopped>(OnMoveStopped);
        events.Subscribe<ActorRespawned>(OnRespawned);
        events.Subscribe<ItemAdded>(e => OnInventoryChanged(e.Owner));
        events.Subscribe<ItemRemoved>(e => OnInventoryChanged(e.Owner));
        events.Subscribe<ItemEquipped>(e => OnInventoryChanged(e.Owner));
        events.Subscribe<ItemUnequipped>(e => OnInventoryChanged(e.Owner));
        events.Subscribe<GoldChanged>(e => OnGoldChanged(e.Owner));
        events.Subscribe<PlayerQuestsChanged>(e => OnQuestsChanged(e.Owner));
        events.Subscribe<SkillLearned>(OnSkillLearned);
        events.Subscribe<PlayerDiscovered>(e => _ = PersistMilestoneAsync(e.Owner.CharacterId, MilestoneKind.Discovery, e.Place.TemplateId));
        events.Subscribe<AchievementUnlocked>(e => _ = PersistMilestoneAsync(e.Owner.CharacterId, MilestoneKind.Achievement, e.Achievement.Id));
        events.Subscribe<PlayerExpChanged>(e => OnExpChanged(e.Owner));
        events.Subscribe<AwayLogChanged>(e => _ = PersistAwayLogAsync(e.Owner.CharacterId, e.Log));
        events.Subscribe<ActorDespawned>(OnDespawned);
    }

    /// <summary>The player left the world (socket closed with Auto-battle off, character switch, an orphan ending): one last full save. Fire-and-forget like every other persist here — <see cref="FlushAsync"/> guards each write with try/catch + logging.</summary>
    private void OnDespawned(ActorDespawned e)
    {
        if (e.Entity is PlayerActor player)
            _ = FlushAsync(player, e.LastPos);
    }

    /// <summary>
    /// Saves everything about <paramref name="player"/> that is persisted at all — position and map, level/exp, gold,
    /// inventory, quests, quest-granted skills — one after the other (a single flush never races its own tables). Everything is snapshotted
    /// before the first await, i.e. on the calling (tick) thread, so the writes see the state at the moment of removal
    /// whatever happens to the actor afterwards. Best-effort like the individual persists: each logs and swallows its own failure.
    /// </summary>
    public async Task FlushAsync(PlayerActor player, Position lastPos)
    {
        var characterId = player.CharacterId;
        var mapId = player.MapId;
        var level = player.Level;
        var exp = player.Exp;
        var kills = player.Kills;
        var gold = player.Gold;
        var items = SnapshotInventory(player);
        var quests = SnapshotQuests(player);
        var skills = SnapshotSkills(player);

        await PersistPositionAsync(characterId, lastPos, mapId);
        await PersistExpAsync(characterId, level, exp, kills);
        await PersistGoldAsync(characterId, gold);
        await PersistInventoryAsync(characterId, items);
        await PersistQuestsAsync(characterId, quests);
        await PersistSkillsAsync(characterId, skills);
    }

    /// <summary>A private copy of the player's quest-granted skill ids — the skill twin of <see cref="SnapshotQuests"/>.</summary>
    public static List<int> SnapshotSkills(PlayerActor player) => player.GrantedSkills.ToList();

    /// <summary>Only a quest grant is stored (a level unlock is derived from the level), so only that source triggers a write — see <see cref="SkillBookController"/>. Fire-and-forget like <see cref="OnQuestsChanged"/>; snapshotted for the same reason.</summary>
    private void OnSkillLearned(SkillLearned e)
    {
        if (e.Source == SkillBookController.SourceQuest)
            _ = PersistSkillsAsync(e.Owner.CharacterId, SnapshotSkills(e.Owner));
    }

    /// <summary>A private copy of the player's item list (the item objects copied too), safe to enumerate on another thread while the tick thread keeps mutating the live inventory.</summary>
    public static List<ItemInstance> SnapshotInventory(PlayerActor player) =>
        player.Inventory.Items.Select(i => new ItemInstance { Id = i.Id, TemplateId = i.TemplateId, Count = i.Count, Slot = i.Slot }).ToList();

    /// <summary>A private copy of the player's quest table (the progress objects copied too) — the quest twin of <see cref="SnapshotInventory"/>.</summary>
    public static Dictionary<int, QuestProgress> SnapshotQuests(PlayerActor player) =>
        player.Quests.ToDictionary(kv => kv.Key, kv => kv.Value.Clone());

    /// <summary>Same fire-and-forget/best-effort treatment as <see cref="OnInventoryChanged"/> — <see cref="PersistGoldAsync"/> guards itself with try/catch + logging.</summary>
    private void OnGoldChanged(PlayerActor owner) =>
        _ = PersistGoldAsync(owner.CharacterId, owner.Gold);

    /// <summary>Same fire-and-forget/best-effort treatment as <see cref="OnGoldChanged"/> — <see cref="PersistExpAsync"/> guards itself with try/catch + logging. Fires on every <see cref="PlayerExpChanged"/>, not just an actual level-up, so a kill/turn-in's XP gain (and the kill count, raised just before a kill's XP is granted) is never lost on a crash before the next level threshold.</summary>
    private void OnExpChanged(PlayerActor owner) =>
        _ = PersistExpAsync(owner.CharacterId, owner.Level, owner.Exp, owner.Kills);

    /// <summary>Same fire-and-forget/best-effort treatment as <see cref="OnMoveStopped"/> — <see cref="PersistInventoryAsync"/> guards itself with try/catch + logging. Hands it a snapshot, never the live list: the write runs off the tick thread and would otherwise enumerate a collection the tick thread is still changing.</summary>
    private void OnInventoryChanged(PlayerActor owner) =>
        _ = PersistInventoryAsync(owner.CharacterId, SnapshotInventory(owner));

    /// <summary>Same fire-and-forget/best-effort treatment as <see cref="OnInventoryChanged"/> — <see cref="PersistQuestsAsync"/> guards itself with try/catch + logging; snapshotted for the same reason.</summary>
    private void OnQuestsChanged(PlayerActor owner) =>
        _ = PersistQuestsAsync(owner.CharacterId, SnapshotQuests(owner));

    /// <summary>Fires the DB write off (fire-and-forget) rather than being awaited by the bus — <see cref="PersistPositionAsync"/> already guards itself with try/catch + logging, so a failure here just gets logged, not thrown at some unrelated caller.</summary>
    private void OnMoveStopped(ActorMoveStopped e)
    {
        if (e.Actor.Type == EntityType.player)
            _ = PersistPositionAsync(((PlayerActor)e.Actor).CharacterId, e.Pos, e.Actor.MapId);
    }

    private void OnRespawned(ActorRespawned e)
    {
        if (e.Actor.Type == EntityType.player)
            _ = PersistPositionAsync(((PlayerActor)e.Actor).CharacterId, e.Actor.Position, e.Actor.MapId);
    }

    /// <summary>Loads the character's persisted position, map and name from the DB and builds a fresh in-memory actor. Ownership must already be validated by the caller.</summary>
    public async Task<PlayerActor> LoadAsync(int characterId, double movementSpeed, Position defaultSpawnPos)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var ch = await db.Characters.FirstOrDefaultAsync(c => c.Id == characterId);

        Position pos;
        string name;
        int gold;
        string mapId;
        int level;
        int exp;
        int kills;
        DateTime? createdUtc;
        if (ch != null)
        {
            pos = new Position(ch.X, ch.Y, ch.Z);
            name = ch.Name;
            gold = ch.Gold;
            mapId = string.IsNullOrWhiteSpace(ch.MapId) ? _world.DefaultMapId : ch.MapId;
            level = Math.Max(1, ch.Level);
            exp = ch.Experience;
            kills = ch.Kills;
            createdUtc = ch.CreatedUtc;

            // The game has one playable map: a character saved anywhere else (an old save from a removed map, a dev map)
            // would be stranded with no way out, so it restarts at the default map's spawn point.
            if (mapId != _world.DefaultMapId)
            {
                _logger.LogInformation("Character {CharacterId} was saved on map '{MapId}'; moving it to '{DefaultMapId}'", characterId, mapId, _world.DefaultMapId);
                mapId = _world.DefaultMapId;
                pos = MapData.GetSpawnPosition(mapId, defaultSpawnPos);
            }
            else if (!MapData.IsWalkable(mapId, pos))
            {
                // The map was re-cut (Hearthfield was scaled to half): a position saved before that can lie outside the new territory.
                _logger.LogInformation("Character {CharacterId} was saved at ({X},{Y}), outside the walkable ground of '{MapId}'; moving it to the spawn point", characterId, pos.X, pos.Y, mapId);
                pos = MapData.GetSpawnPosition(mapId, defaultSpawnPos);
            }
        }
        else
        {
            _logger.LogWarning("Character {CharacterId} not found when loading position; using default spawn", characterId);
            pos = defaultSpawnPos;
            name = "?";
            gold = 0;
            mapId = _world.DefaultMapId;
            level = 1;
            exp = 0;
            kills = 0;
            createdUtc = null;
        }

        var items = await db.CharacterItems.Where(i => i.CharacterId == characterId).ToListAsync();
        var questRows = await db.CharacterQuests.Where(q => q.CharacterId == characterId).ToListAsync();
        var skillRows = await db.CharacterSkills.Where(s => s.CharacterId == characterId).ToListAsync();
        var milestoneRows = await db.CharacterMilestones.Where(m => m.CharacterId == characterId).ToListAsync();

        // Base pool is the same 100/100 every fresh character starts with; a returning character above
        // Level 1 gets its accumulated LevelingConfig.HpPerLevel/MpPerLevel growth added on top so it
        // doesn't reset to the base pool on every reconnect — see LevelController.GrantExp, which applies
        // this same growth live on an actual level-up.
        var maxHp = 100 + _leveling.HpPerLevel * (level - 1);
        var maxMp = 100 + _leveling.MpPerLevel * (level - 1);
        var health = new HealthState { Hp = maxHp, MaxHp = maxHp };
        var actor = new PlayerActor
        {
            Id = characterId,
            Type = EntityType.player,
            MapId = mapId,
            CharacterId = characterId,
            Name = name,
            MovementSpeed = movementSpeed,
            Gold = gold,
            Level = level,
            Exp = exp,
            Kills = kills,
            CreatedUtc = createdUtc,
            Health = health,
            Mana = new ManaState { Mp = maxMp, MaxMp = maxMp },
            Battle = new RpgUnitModel(new Stats { Health = maxHp }, health),
            Movement = new MovementState { Pos = pos },
            Inventory = new InventoryState
            {
                Items = items.Select(i => new ItemInstance
                {
                    Id = i.InstanceId,
                    TemplateId = i.TemplateId,
                    Count = i.Count,
                    Slot = i.Slot.HasValue ? (EquipSlot)i.Slot.Value : (EquipSlot?)null
                }).ToList()
            }
        };

        foreach (var q in questRows)
            actor.Quests[q.QuestId] = q.ToProgress();
        foreach (var s in skillRows)
            actor.GrantedSkills.Add(s.SkillTemplateId);
        foreach (var m in milestoneRows)
            actor.AddMilestone(m.Kind, m.RefId);

        return actor;
    }

    public async Task PersistPositionAsync(int characterId, Position pos, string mapId)
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var ch = await db.Characters.FirstOrDefaultAsync(c => c.Id == characterId);
            if (ch != null)
            {
                ch.X = pos.X;
                ch.Y = pos.Y;
                ch.Z = pos.Z;
                ch.MapId = mapId;
                await db.SaveChangesAsync();
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to persist position for character {CharacterId}", characterId);
        }
    }

    public async Task PersistGoldAsync(int characterId, int gold)
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var ch = await db.Characters.FirstOrDefaultAsync(c => c.Id == characterId);
            if (ch != null)
            {
                ch.Gold = gold;
                await db.SaveChangesAsync();
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to persist gold for character {CharacterId}", characterId);
        }
    }

    public async Task PersistExpAsync(int characterId, int level, int exp, int kills)
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var ch = await db.Characters.FirstOrDefaultAsync(c => c.Id == characterId);
            if (ch != null)
            {
                ch.Level = level;
                ch.Experience = exp;
                ch.Kills = kills;
                await db.SaveChangesAsync();
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to persist level/experience/kills for character {CharacterId}", characterId);
        }
    }

    /// <summary>
    /// Replaces this character's persisted item rows wholesale with <paramref name="items"/> — a SNAPSHOT, never the live list (the write runs off the tick thread). Best-effort,
    /// fire-and-forget like <see cref="PersistPositionAsync"/>, but the saves of one hero are serialized and the newest snapshot waiting wins (<see cref="LatestWriteQueue{TKey}"/>):
    /// a save that lost a race against another would not be a lost race but a lost snapshot, the database keeping an older bag until the next change. The returned task completes
    /// once this snapshot, or a newer one, is stored.
    /// </summary>
    public Task PersistInventoryAsync(int characterId, IReadOnlyList<ItemInstance> items) =>
        _inventoryWrites.Write(characterId, async () =>
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
                var existing = await db.CharacterItems.Where(i => i.CharacterId == characterId).ToListAsync();
                db.CharacterItems.RemoveRange(existing);
                foreach (var item in items)
                {
                    db.CharacterItems.Add(new CharacterItem
                    {
                        CharacterId = characterId,
                        InstanceId = item.Id,
                        TemplateId = item.TemplateId,
                        Count = item.Count,
                        Slot = item.Slot.HasValue ? (int)item.Slot.Value : (int?)null
                    });
                }
                await db.SaveChangesAsync();
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to persist inventory for character {CharacterId}", characterId);
            }
        });

    /// <summary>Replaces this character's persisted quest-progress rows wholesale with the snapshot <paramref name="quests"/> — same wholesale-replace/best-effort treatment as <see cref="PersistInventoryAsync"/>, including the serialized newest-snapshot-wins saves (quest progress is worse to lose than loot).</summary>
    public Task PersistQuestsAsync(int characterId, IReadOnlyDictionary<int, QuestProgress> quests) =>
        _questWrites.Write(characterId, async () =>
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
                var existing = await db.CharacterQuests.Where(q => q.CharacterId == characterId).ToListAsync();
                db.CharacterQuests.RemoveRange(existing);
                foreach (var (questId, progress) in quests)
                    db.CharacterQuests.Add(CharacterQuest.FromProgress(characterId, questId, progress));
                await db.SaveChangesAsync();
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to persist quests for character {CharacterId}", characterId);
            }
        });

    /// <summary>Replaces this character's quest-granted skill rows wholesale with the snapshot <paramref name="skillTemplateIds"/> — same wholesale-replace/best-effort treatment as <see cref="PersistQuestsAsync"/>, including the serialized newest-snapshot-wins saves.</summary>
    public Task PersistSkillsAsync(int characterId, IReadOnlyCollection<int> skillTemplateIds) =>
        _skillWrites.Write(characterId, async () =>
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
                var existing = await db.CharacterSkills.Where(s => s.CharacterId == characterId).ToListAsync();
                db.CharacterSkills.RemoveRange(existing);
                foreach (var id in skillTemplateIds)
                    db.CharacterSkills.Add(new CharacterSkill { CharacterId = characterId, SkillTemplateId = id });
                await db.SaveChangesAsync();
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to persist skills for character {CharacterId}", characterId);
            }
        });

    /// <summary>Writes every column of the hero's away log from <paramref name="log"/> (an opening replaces whatever an older log left), best-effort like the other persists; see <see cref="RunAwayWriteAsync"/> for the ordering.</summary>
    public Task PersistAwayLogAsync(int characterId, AwayLog log) =>
        RunAwayWriteAsync(() => MutateCharacterAsync(characterId, "save the away log", ch =>
        {
            ch.WriteAway(log);
            return true;
        }));

    /// <summary>Closes the hero's away log: all its columns back to nothing. Called when a connection reaches the hero (<see cref="CharacterService.AttachOrCreateAsync"/>), whether the hero was still an orphan or its log is all that is left of an orphan that ended; a hero with no log costs one read.</summary>
    public Task ClearAwayLogAsync(int characterId) =>
        RunAwayWriteAsync(() => MutateCharacterAsync(characterId, "clear the away log", ch =>
        {
            if (!ch.HasAway) return false;
            ch.WriteAway(null);
            return true;
        }));

    /// <summary>Loads the character's row, lets <paramref name="apply"/> change it (true = something changed, save it) and saves; a failure is logged as "Failed to <paramref name="what"/> for character {id}", never thrown.</summary>
    private async Task MutateCharacterAsync(int characterId, string what, Func<Character, bool> apply)
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var ch = await db.Characters.FirstOrDefaultAsync(c => c.Id == characterId);
            if (ch != null && apply(ch))
                await db.SaveChangesAsync();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to {What} for character {CharacterId}", what, characterId);
        }
    }

    /// <summary>Queues <paramref name="write"/> behind the away-log writes asked for before it. The writes come from the tick thread (events) and from a connection's select (the clear), and each one is a plain load-set-save of the row, so without a queue two of them could finish in the wrong order and bring back a log that had just been closed. <paramref name="write"/> must not throw (the queue would stall on it).</summary>
    private Task RunAwayWriteAsync(Func<Task> write)
    {
        lock (_awayWritesGate)
            return _awayWrites = _awayWrites.ContinueWith(_ => write(), TaskScheduler.Default).Unwrap();
    }

    /// <summary>
    /// What a message about the hero's time away may say, as of now, for the account's hero that has an away log (the one that left last, should there be several): the hero's name
    /// and level, its saved away log and whether the hero is, right now, an orphan with Auto-battle still on (the live check; it is false for a hero that is connected or not in the
    /// world, e.g. after a restart). Null when none of the account's heroes has a log. Reads the row and the entity registry without going through the game loop, like the other plain reads.
    /// </summary>
    public async Task<AwayFacts?> GetAwayFactsOfAccountAsync(int accountId)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var hero = await db.Characters.AsNoTracking().Where(c => c.AccountId == accountId).Where(Character.HasAwayLog)
            .OrderByDescending(c => c.AwaySinceUtc).FirstOrDefaultAsync();
        if (hero == null)
            return null;

        var actor = _entities.GetPlayer(hero.Id);
        return new AwayFacts(hero.Id, hero.Name, hero.Level, hero.ReadAway(), FightingNow: actor is { Orphaned: true } && actor.AutoBattle.Enabled);
    }

    /// <summary>
    /// APPENDS one <see cref="CharacterMilestone"/> row (Discovery Log place / achievement) at the moment of the unlock — unlike the wholesale-replace
    /// persists above, milestones are never rewritten or deleted, so nothing about them is flushed on despawn. Idempotent (an existing row for the same
    /// (character, kind, ref) is left alone, so a repeated call cannot trip the unique index); best-effort like the others, a failure is logged and
    /// the unlock merely repeats after a reconnect.
    /// </summary>
    public async Task PersistMilestoneAsync(int characterId, MilestoneKind kind, int refId)
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            if (await db.CharacterMilestones.AnyAsync(m => m.CharacterId == characterId && m.Kind == kind && m.RefId == refId)) return;
            db.CharacterMilestones.Add(new CharacterMilestone { CharacterId = characterId, Kind = kind, RefId = refId, UnlockedAtUtc = DateTime.UtcNow });
            await db.SaveChangesAsync();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to persist {Kind} milestone {RefId} for character {CharacterId}", kind, refId, characterId);
        }
    }
}
