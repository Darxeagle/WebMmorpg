using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
using static AutoBattleTestKit;

/// <summary>
/// The skill book (<see cref="SkillBookController"/>): which skills a player knows (level unlock from
/// <see cref="SkillCastParams.UnlockLevel"/>, quest grant), the <see cref="SkillLearned"/> event, the cast gate
/// (<see cref="SkillConfig.EnforceLearnedSkills"/> — ON in these tests, unlike <see cref="TestServices"/>' default), the
/// auto-battle rotation, the quest-reward grant with its DB round trip and the three packet shapes. Real shipped skill
/// content throughout: Heroic Strike 1 (grant only, dropped from the kit 2026-10-29), Whirlwind 2 (L4), Charge 3 (known from the start), Rallying Cry 4 (L6), Execute 5 (L8),
/// Mage 6-10 (-1 = grant only), auto-attacks 20/21, monster skills 101+.
/// </summary>
[Collection("MapData tests")] // the rotation test replaces the process-wide MapData
public class SkillBookTests
{
    private const string Open = "test_skillbook_open";

    private const int HeroicStrike = 1;
    private const int WhirlwindSlash = 2;
    private const int Charge = 3;
    private const int RallyingCry = 4;
    private const int Execute = 5;
    private const int Fireball = 6;
    private const int AutoAttackMelee = 20;
    private const int MonsterSkill = 102; // Venom Sting

    private const int GiverTemplateId = 7201;
    private const int QuestId = 9801;
    private const int FinisherTemplateId = 7203;

    private static readonly NpcTemplate Dummy = new(TemplateId: 7202, Name: "SkillBookDummy", Stats: new Stats { Health = 1000, AttackDamage = 1 });
    private static readonly NpcTemplate GiverT = new(TemplateId: GiverTemplateId, Name: "SkillBookGiver", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));

    private static readonly NpcTemplate FinisherT = new(TemplateId: FinisherTemplateId, Name: "SkillBookFinisher", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));

    public SkillBookTests() => LoadMaps("webrpg_test_maps_skill_book", (Open, "[2000,2000]", ""));

    private static TestServiceBundle Build(bool enforce = true) =>
        TestServices.Build(skillConfig: new SkillConfig { EnforceLearnedSkills = enforce });

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildWithPlayer(bool enforce = true, int level = 1)
    {
        var bundle = Build(enforce);
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = level;
        return (bundle, player);
    }

    private static SkillCastTemplate Skill(int id) => GameData.GetSkillCast(id);

    private static JsonElement Json(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement;

    // ---- Knows / LearnedIds / Grant ---------------------------------------------------------------------------------

    [Fact]
    public async Task Knows_FollowsTheUnlockLevel_AndAGrantOverridesIt()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;

        Assert.False(SkillBookController.Knows(player, Skill(HeroicStrike)));   // -1: dropped from the kit, grant only
        Assert.True(SkillBookController.Knows(player, Skill(Charge)));          // 0 = the first skill, known from the start
        Assert.True(SkillBookController.Knows(player, Skill(AutoAttackMelee))); // 0 as well
        Assert.True(SkillBookController.Knows(player, Skill(MonsterSkill)));    // 0 as well (never gated anyway)

        player.Level = 3;
        Assert.False(SkillBookController.Knows(player, Skill(WhirlwindSlash))); // L4
        player.Level = 4;
        Assert.True(SkillBookController.Knows(player, Skill(WhirlwindSlash)));
        player.Level = 8;
        Assert.True(SkillBookController.Knows(player, Skill(Execute)));         // L8: exactly the threshold
        Assert.False(SkillBookController.Knows(player, Skill(Fireball)));       // -1: never by level, even at 8...
        player.Level = 15;
        Assert.False(SkillBookController.Knows(player, Skill(Fireball)));       // ...or at the cap

        player.GrantedSkills.Add(Fireball);
        Assert.True(SkillBookController.Knows(player, Skill(Fireball)));        // ...until granted
    }

    [Fact]
    public async Task ShippedUnlockLevels_AreTheOnboardingTable_AndMageSkillsAreGrantOnly()
    {
        var (bundle, _) = await BuildWithPlayer();
        using var __ = bundle;

        Assert.Equal(new[] { -1, 4, 0, 6, 8 }, new[] { HeroicStrike, WhirlwindSlash, Charge, RallyingCry, Execute }.Select(id => Skill(id).Params.UnlockLevel));
        for (var id = 6; id <= 10; id++) Assert.Equal(-1, Skill(id).Params.UnlockLevel);
        foreach (var ct in GameData.GetSkillCasts().Where(c => !c.IsPlayerSkill())) Assert.Equal(0, ct.Params.UnlockLevel);
    }

    [Fact]
    public async Task LearnedIds_ListsOnlyKnownPlayerSkills_NeverAutoAttackOrMonsterSkills()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;

        Assert.Equal(new[] { Charge }, SkillBookController.LearnedIds(player)); // the first skill, from the start
        player.Level = 4;
        Assert.Equal(new[] { WhirlwindSlash, Charge }, SkillBookController.LearnedIds(player));
        player.GrantedSkills.Add(Fireball);
        Assert.Equal(new[] { WhirlwindSlash, Charge, Fireball }, SkillBookController.LearnedIds(player));
    }

    [Fact]
    public async Task SkillsUnlockedBetween_NamesTheSkillsUnlockedInTheRange_InUnlockOrder_NeverStartingOrGrantOnlySkills()
    {
        var (bundle, _) = await BuildWithPlayer();
        using var __ = bundle;
        string Name(int id) => Skill(id).Name;
        string[] Between(int lo, int hi) => SkillBookController.SkillsUnlockedBetween(lo, hi).Select(skill => skill.Name).ToArray();

        Assert.Empty(Between(1, 3));                                                              // before the first level unlock (Whirlwind, L4)
        Assert.Equal(new[] { Name(WhirlwindSlash) }, Between(1, 4));                             // one unlock; the upper bound is inclusive
        Assert.Empty(Between(4, 5));                                                              // the lower bound is exclusive
        Assert.Equal(new[] { Name(RallyingCry) }, Between(5, 6));
        Assert.Equal(new[] { Name(RallyingCry), Name(Execute) }, Between(4, 8));                 // several, ascending by unlock level
        Assert.Equal(new[] { Name(WhirlwindSlash), Name(RallyingCry), Name(Execute) }, Between(1, 15));
        Assert.Empty(Between(8, 15));                                                             // nothing above Execute
        Assert.Empty(Between(6, 4));                                                              // an inverted range is empty

        // A range that reaches down past 0 still holds only real level unlocks: not Charge (unlock level 0, known from the start), not the grant-only (-1) mage skills.
        var all = new[] { Name(WhirlwindSlash), Name(RallyingCry), Name(Execute) };
        Assert.Equal(all, Between(0, 15));
        Assert.Equal(all, Between(-5, 15));
        Assert.Empty(Between(-5, 0));
        Assert.Empty(Between(-5, -1));
    }

    [Fact]
    public async Task Grant_TeachesOnce_PublishesSkillLearnedAsQuest_AndRefusesBadOrKnownSkills()
    {
        var (bundle, player) = await BuildWithPlayer(level: 5);
        using var _ = bundle;
        var learned = new List<SkillLearned>();
        bundle.Events.Subscribe<SkillLearned>(learned.Add);

        Assert.True(bundle.SkillBook.Grant(player, Execute)); // L8 skill at level 5: an early reward
        Assert.Contains(Execute, player.GrantedSkills);
        var e = Assert.Single(learned);
        Assert.Equal((Execute, SkillBookController.SourceQuest, 5), (e.Skill.TemplateId, e.Source, e.Level));

        Assert.False(bundle.SkillBook.Grant(player, Execute));       // already granted
        Assert.False(bundle.SkillBook.Grant(player, Charge));        // already known from the start: nothing to teach
        Assert.False(bundle.SkillBook.Grant(player, AutoAttackMelee)); // not a player skill
        Assert.False(bundle.SkillBook.Grant(player, MonsterSkill));
        Assert.False(bundle.SkillBook.Grant(player, 987654));        // unknown template
        Assert.Single(learned);
        Assert.Equal(new[] { Execute }, player.GrantedSkills);
    }

    // ---- SkillLearned on level-up -------------------------------------------------------------------------------------

    [Fact]
    public async Task LevelUp_PublishesSkillLearnedExactlyAtTheThreshold()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        var learned = new List<SkillLearned>();
        bundle.Events.Subscribe<SkillLearned>(learned.Add);

        bundle.Levels.GrantExp(player, 50);   // no level gained
        bundle.Levels.GrantExp(player, 50);   // 1 -> 2 (100): nothing opens at 2 (Charge is known from the start, Heroic Strike is gone)
        bundle.Levels.GrantExp(player, 175);  // 2 -> 3 (175): nothing either
        Assert.Empty(learned);
        bundle.Levels.GrantExp(player, 300);  // 3 -> 4 (300): Whirlwind Slash
        var e = Assert.Single(learned);
        Assert.Equal((WhirlwindSlash, SkillBookController.SourceLevel, 4), (e.Skill.TemplateId, e.Source, e.Level));
        Assert.Same(player, e.Owner);
    }

    [Fact]
    public async Task MultiLevelGrant_AnnouncesEachLevelsSkillsOnceInOrder_AndSkipsLevelsWithNone()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        var learned = new List<SkillLearned>();
        bundle.Events.Subscribe<SkillLearned>(learned.Add);

        bundle.Levels.GrantExp(player, 1750); // 100+175+300+475+700: 1 -> 6 in one grant
        Assert.Equal(6, player.Level);
        Assert.Equal(new[] { WhirlwindSlash, RallyingCry }, learned.Select(x => x.Skill.TemplateId)); // L4, L6 (nothing at L2, L3, L5)
        Assert.Equal(new[] { 4, 6 }, learned.Select(x => x.Level));
        Assert.All(learned, x => Assert.Equal(SkillBookController.SourceLevel, x.Source));
    }

    [Fact]
    public async Task LevelUp_DoesNotAnnounceASkillAlreadyGrantedByAQuest()
    {
        var (bundle, player) = await BuildWithPlayer(level: 7);
        using var _ = bundle;
        Assert.True(bundle.SkillBook.Grant(player, Execute)); // L8 skill, taught early
        var learned = new List<SkillLearned>();
        bundle.Events.Subscribe<SkillLearned>(learned.Add);

        bundle.Levels.GrantExp(player, 1500); // 7 -> 8 (and on): Execute is already ours
        Assert.True(player.Level >= 8);
        Assert.DoesNotContain(learned, x => x.Skill.TemplateId == Execute);
    }

    // ---- the cast gate ------------------------------------------------------------------------------------------------

    [Fact]
    public async Task LockedCast_IsASilentNoOp_NoManaNoCooldownNoCastStarted()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));
        var started = new List<CastStarted>();
        var interrupted = new List<CastInterrupted>();
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1) started.Add(e); });
        bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == 1) interrupted.Add(e); });
        var mpBefore = player.Mana.Mp;

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);   // L2: locked at level 1
        await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);       // grant-only: locked
        bundle.Loop.AdvanceTicks(60);

        Assert.Empty(started);
        Assert.Empty(interrupted);
        Assert.Equal(1000, dummy.Health.Hp);
        Assert.Equal(mpBefore, player.Mana.Mp);
        Assert.True(bundle.SkillCtl.CooldownReady(player, Skill(HeroicStrike)));
        Assert.True(bundle.SkillCtl.CooldownReady(player, Skill(Fireball)));
        Assert.False(bundle.SkillCtl.HasActiveCast(player));
    }

    [Fact]
    public async Task LearnedCast_WorksByLevel_AndByGrant()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Equal(1000, dummy.Health.Hp);      // grant only: locked
        Assert.True(bundle.SkillBook.Grant(player, HeroicStrike));
        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Equal(1000 - 30, dummy.Health.Hp); // granted: lands exactly like in SkillCastTests

        var started = new List<CastStarted>();
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1) started.Add(e); });
        await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
        Assert.Empty(started);                    // still locked
        Assert.True(bundle.SkillBook.Grant(player, Fireball));
        await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
        Assert.Contains(started, e => e.CastTemplate.TemplateId == Fireball);
    }

    [Fact]
    public async Task Gate_IsOffWhenTheConfigFlagIsOff()
    {
        var (bundle, player) = await BuildWithPlayer(enforce: false, level: 1);
        using var _ = bundle;
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Equal(1000 - 30, dummy.Health.Hp);
    }

    [Fact]
    public async Task AutoAttack_IsNeverGated_EvenAtLevelOneWithTheGateOn()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));
        var swings = 0;
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1 && e.CastTemplate.Params.CastShape == CastShape.AutoAttack) swings++; });

        Assert.True(bundle.SkillCtl.CanCast(player, Skill(AutoAttackMelee)));
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(60);

        Assert.True(swings > 0);
        Assert.True(dummy.Health.Hp < 1000);
    }

    [Fact]
    public async Task NpcCasters_AreNeverGated_EvenForASkillAPlayerWouldNotYetKnow()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        var npc = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));
        var started = new List<CastStarted>();
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == npc.Id) started.Add(e); });

        Assert.True(bundle.SkillCtl.CanCast(npc, Skill(HeroicStrike)));      // a player-class skill, but the caster is an NPC
        Assert.False(bundle.SkillCtl.CanCast(player, Skill(HeroicStrike)));  // the same skill for the level-1 player
        bundle.SkillCtl.StartCast(npc, HeroicStrike, player.Id, null);
        bundle.SkillCtl.StartCast(npc, MonsterSkill, player.Id, null);       // a real monster skill (UnlockLevel 0)

        Assert.Contains(started, e => e.CastTemplate.TemplateId == HeroicStrike);
    }

    // ---- auto-battle rotation -----------------------------------------------------------------------------------------

    [Fact]
    public void AutoBattleRotation_SkipsLockedSkills_AndPicksThemUpTheMomentTheyAreLearned()
    {
        using var bundle = TestServices.Build(
            combatConfig: new CombatConfig { MinDamage = 10, MaxDamage = 10 },
            skillConfig: new SkillConfig { EnforceLearnedSkills = true });
        var health = new HealthState { Hp = 100, MaxHp = 100 };
        var player = new PlayerActor
        {
            Id = 1, CharacterId = 1, Name = "Ab1", Type = EntityType.player, MapId = Open, MovementSpeed = 100,
            Movement = new MovementState { Pos = P(2000, 2000) }, Health = health,
            Battle = new RpgUnitModel(new Stats { Health = 100 }, health),
            Mana = new ManaState { Mp = 100, MaxMp = 100 },
        };
        bundle.Entities.AddPlayer(player);
        var monster = Spawn(bundle, Mob(Open, 9301), P(2030, 2000));
        var cast = new List<int>();
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1 && e.CastTemplate.Params.CastShape != CastShape.AutoAttack) cast.Add(e.CastTemplate.TemplateId); });
        var cooldownRejections = 0;
        bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == 1 && e.Reason == "cooldown" && e.CastTemplate.Params.CastShape != CastShape.AutoAttack) cooldownRejections++; });

        bundle.AutoBattle.Enable(player, new[] { HeroicStrike, RallyingCry });
        Assert.True(player.AutoBattle.Enabled);
        Assert.Equal(new[] { HeroicStrike, RallyingCry }, player.AutoBattle.SkillIds); // the saved rotation keeps locked entries
        Ticks(bundle, 200);

        Assert.Empty(cast);                                       // both locked at level 1: the swing carries the fight
        Assert.Equal(0, cooldownRejections);
        Assert.True(monster.Health.Hp <= monster.Health.MaxHp - 30); // swings kept landing

        Assert.True(bundle.SkillBook.Grant(player, HeroicStrike)); // learn Heroic Strike mid-fight (it is grant only now)
        Ticks(bundle, 200);
        Assert.Contains(HeroicStrike, cast);
        Assert.DoesNotContain(RallyingCry, cast);                 // L6: still locked
    }

    // ---- quest reward -------------------------------------------------------------------------------------------------

    private static QuestTemplate SkillQuest(int rewardSkill) =>
        new(Id: QuestId, Name: "Book Quest", Description: "learn", GiverNpcTemplateId: GiverTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.None, ObjectiveTemplateId: 0, ObjectiveCount: 0, RewardGold: 5,
            TurnInNpcTemplateId: FinisherT.TemplateId, RewardSkillTemplateId: rewardSkill);

    [Fact]
    public async Task QuestTurnIn_GrantsTheRewardSkill_Announces_AndStillWorksAboveTheSkillsLevel()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        using var overlay = new QuestDataOverlay(SkillQuest(Execute));
        var giver = bundle.Npcs.Spawn(GiverT, PlayerController.DefaultSpawnPos);
        var finisher = bundle.Npcs.Spawn(FinisherT, PlayerController.DefaultSpawnPos);
        var learned = new List<SkillLearned>();
        bundle.Events.Subscribe<SkillLearned>(learned.Add);

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestId));
        Assert.False(SkillBookController.Knows(player, Skill(Execute)));
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, QuestId));

        Assert.True(SkillBookController.Knows(player, Skill(Execute)));  // a level-1 character knows an L8 skill
        var e = Assert.Single(learned);
        Assert.Equal((Execute, SkillBookController.SourceQuest, 1), (e.Skill.TemplateId, e.Source, e.Level));

        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));
        var started = new List<CastStarted>();
        bundle.Events.Subscribe<CastStarted>(c => started.Add(c));
        await bundle.Skills.HandleCastStartAsync(1, Execute, dummy.Id, null);
        Assert.Contains(started, c => c.CastTemplate.TemplateId == Execute);
    }

    [Fact]
    public async Task QuestWithoutARewardSkill_GrantsNothing()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        using var overlay = new QuestDataOverlay(SkillQuest(0));
        var giver = bundle.Npcs.Spawn(GiverT, PlayerController.DefaultSpawnPos);
        var finisher = bundle.Npcs.Spawn(FinisherT, PlayerController.DefaultSpawnPos);
        var learned = new List<SkillLearned>();
        bundle.Events.Subscribe<SkillLearned>(learned.Add);

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestId));
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, QuestId));
        Assert.Empty(learned);
        Assert.Empty(player.GrantedSkills);
    }

    [Fact]
    public async Task QuestGrantedSkill_IsPersisted_AndSurvivesReload_ButLevelUnlocksAreNotStored()
    {
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        var provider = services.BuildServiceProvider();
        int characterId;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var character = new Character { AccountId = 1, Name = "Book", Level = 1, X = 400, Y = 300, Z = 0 };
            db.Characters.Add(character);
            await db.SaveChangesAsync();
            characterId = character.Id;
        }

        using (var bundle = TestServices.Build(provider: provider, skillConfig: new SkillConfig { EnforceLearnedSkills = true }))
        {
            using var overlay = new QuestDataOverlay(SkillQuest(Execute));
            await bundle.Characters.AttachOrCreateAsync(characterId);
            var player = bundle.Entities.GetPlayer(characterId);
            var giver = bundle.Npcs.Spawn(GiverT, PlayerController.DefaultSpawnPos);
            var finisher = bundle.Npcs.Spawn(FinisherT, PlayerController.DefaultSpawnPos);
            Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestId));
            bundle.Levels.GrantExp(player, 100); // L2: a LEVEL unlock (Heroic Strike), which must not be stored
            Assert.True(bundle.Quests.TryTurnIn(player, finisher, QuestId));

            // The writes are fire-and-forget: wait for the skill row instead of sleeping a fixed time.
            await WaitFor(provider, db => db.CharacterSkills.Any(s => s.CharacterId == characterId));
            using var scope = provider.CreateScope();
            var rows = scope.ServiceProvider.GetRequiredService<GameDbContext>().CharacterSkills.Where(s => s.CharacterId == characterId).ToList();
            Assert.Equal(new[] { Execute }, rows.Select(r => r.SkillTemplateId));
        }

        using var reconnected = TestServices.Build(provider: provider, skillConfig: new SkillConfig { EnforceLearnedSkills = true });
        await reconnected.Characters.AttachOrCreateAsync(characterId);
        var reloaded = reconnected.Entities.GetPlayer(characterId);
        Assert.Equal(new[] { Execute }, reloaded.GrantedSkills);
        Assert.True(SkillBookController.Knows(reloaded, Skill(Execute)));
    }

    [Fact]
    public async Task FlushAsync_WritesTheGrantedSkills_ReplacingWhatWasThere()
    {
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        var provider = services.BuildServiceProvider();
        int characterId;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var character = new Character { AccountId = 1, Name = "Flush", Level = 1, X = 400, Y = 300, Z = 0 };
            db.Characters.Add(character);
            db.CharacterSkills.Add(new CharacterSkill { CharacterId = 777, SkillTemplateId = Fireball }); // someone else's row: untouched
            await db.SaveChangesAsync();
            characterId = character.Id;
        }

        using var bundle = TestServices.Build(provider: provider);
        await bundle.Characters.AttachOrCreateAsync(characterId);
        var player = bundle.Entities.GetPlayer(characterId);
        player.GrantedSkills.Add(Charge);
        player.GrantedSkills.Add(Fireball);
        await bundle.Players.FlushAsync(player, player.Position);
        player.GrantedSkills.Remove(Charge);
        await bundle.Players.FlushAsync(player, player.Position);

        using var check = provider.CreateScope();
        var all = check.ServiceProvider.GetRequiredService<GameDbContext>().CharacterSkills.ToList();
        Assert.Equal(new[] { Fireball }, all.Where(s => s.CharacterId == characterId).Select(s => s.SkillTemplateId));
        Assert.Single(all, s => s.CharacterId == 777);
    }

    private static async Task WaitFor(IServiceProvider provider, Func<GameDbContext, bool> condition)
    {
        for (var i = 0; i < 100; i++)
        {
            using (var scope = provider.CreateScope())
                if (condition(scope.ServiceProvider.GetRequiredService<GameDbContext>())) return;
            await Task.Delay(20);
        }
        Assert.Fail("the awaited DB write never arrived");
    }

    // ---- packets ------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task LearnedSkillsPacket_IsTheOwnersWholeList_InExactJson()
    {
        var (bundle, player) = await BuildWithPlayer(level: 3);
        using var _ = bundle;
        Assert.Equal("{\"type\":\"LearnedSkills\",\"payload\":{\"skills\":[3]}}", JsonSerializer.Serialize(PacketFactory.BuildLearnedSkillsPacket(player)));

        player.GrantedSkills.Add(Fireball);
        Assert.Equal("{\"type\":\"LearnedSkills\",\"payload\":{\"skills\":[3,6]}}", JsonSerializer.Serialize(PacketFactory.BuildLearnedSkillsPacket(player)));

        player.Level = 1;
        player.GrantedSkills.Clear();
        Assert.Equal("{\"type\":\"LearnedSkills\",\"payload\":{\"skills\":[3]}}", JsonSerializer.Serialize(PacketFactory.BuildLearnedSkillsPacket(player))); // Charge is known from the start
    }

    [Fact]
    public async Task SkillLearnedPacket_CarriesIdNameSourceAndLevel_InExactJson()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var _ = bundle;

        Assert.Equal("{\"type\":\"SkillLearned\",\"payload\":{\"skillId\":1,\"name\":\"Heroic Strike\",\"source\":\"level\",\"level\":2}}",
            JsonSerializer.Serialize(PacketFactory.BuildSkillLearnedPacket(new SkillLearned(player, Skill(HeroicStrike), SkillBookController.SourceLevel, 2))));
        Assert.Equal("{\"type\":\"SkillLearned\",\"payload\":{\"skillId\":5,\"name\":\"Execute\",\"source\":\"quest\",\"level\":1}}",
            JsonSerializer.Serialize(PacketFactory.BuildSkillLearnedPacket(new SkillLearned(player, Skill(Execute), SkillBookController.SourceQuest, 1))));
    }

    [Fact]
    public async Task SkillCatalogEntries_CarryUnlockLevel()
    {
        var (bundle, _) = await BuildWithPlayer();
        using var __ = bundle;
        var entries = Json(PacketFactory.BuildSkillCatalogPacket()).GetProperty("payload").EnumerateArray().ToDictionary(x => x.GetProperty("templateId").GetInt32());

        Assert.Equal(-1, entries[HeroicStrike].GetProperty("unlockLevel").GetInt32());
        Assert.Equal(0, entries[Charge].GetProperty("unlockLevel").GetInt32());
        Assert.Equal("Charge", entries[Charge].GetProperty("castShape").GetString()); // the client plays the attack clip for the whole dash
        Assert.Equal(8, entries[Execute].GetProperty("unlockLevel").GetInt32());
        Assert.Equal(-1, entries[Fireball].GetProperty("unlockLevel").GetInt32());
        Assert.Equal(0, entries[AutoAttackMelee].GetProperty("unlockLevel").GetInt32());
        Assert.All(entries.Values, x => Assert.True(x.TryGetProperty("unlockLevel", out _)));
    }

    [Fact]
    public async Task DialoguePackets_NameTheRewardSkill_OrNull()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        using var overlay = new QuestDataOverlay(SkillQuest(Execute));
        var giver = bundle.Npcs.Spawn(GiverT, PlayerController.DefaultSpawnPos);
        var finisher = bundle.Npcs.Spawn(FinisherT, PlayerController.DefaultSpawnPos);

        var offered = Json(PacketFactory.BuildDialoguePacket(giver, player)).GetProperty("payload").GetProperty("offerable").EnumerateArray().Single(q => q.GetProperty("questId").GetInt32() == QuestId);
        Assert.Equal("Execute", offered.GetProperty("rewardSkillName").GetString());

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestId));
        var active = Json(PacketFactory.BuildDialoguePacket(finisher, player)).GetProperty("payload").GetProperty("active").EnumerateArray().Single(q => q.GetProperty("questId").GetInt32() == QuestId);
        Assert.Equal("Execute", active.GetProperty("rewardSkillName").GetString());
    }

    [Fact]
    public async Task DialoguePackets_RewardSkillNameIsNull_WhenTheQuestTeachesNothing()
    {
        var (bundle, player) = await BuildWithPlayer(level: 1);
        using var _ = bundle;
        using var overlay = new QuestDataOverlay(SkillQuest(0));
        var giver = bundle.Npcs.Spawn(GiverT, PlayerController.DefaultSpawnPos);

        var offered = Json(PacketFactory.BuildDialoguePacket(giver, player)).GetProperty("payload").GetProperty("offerable").EnumerateArray().Single(q => q.GetProperty("questId").GetInt32() == QuestId);
        Assert.True(offered.TryGetProperty("rewardSkillName", out var name));
        Assert.Equal(JsonValueKind.Null, name.ValueKind);
    }
}
