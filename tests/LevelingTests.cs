using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the leveling system introduced alongside the shared-BattleSystem-<see cref="Stats"/> rework of
/// <see cref="NpcTemplate"/>: <see cref="NpcTemplate.EffectiveStats"/>'s per-level scaling math, and
/// <see cref="LevelController"/>'s XP accumulation/level-up/HP-MP-growth policy, driven both directly and
/// via the real monster-kill hook (<see cref="NpcController.HandleDeath"/>). Local synthetic
/// <see cref="NpcTemplate"/>s throughout — same "don't depend on production tuning" convention
/// <see cref="LootServiceTests"/> already documents — rather than the real roster.
///
/// Quest-turn-in's own <see cref="QuestTemplate.RewardExp"/> hook (<see cref="QuestController.TryTurnIn"/>)
/// isn't covered here against real <see cref="GameData"/> quest content: every quest currently synced from
/// the Sheet has <c>RewardExp == 0</c> (not yet authored on any real quest), and <see cref="GameData"/>'s
/// quest table has no test-only override seam the way an NPC template can just be constructed inline — the
/// one-line hook itself mirrors the adjacent, already-tested <c>RewardGold</c>/<c>RewardItemTemplateId</c>
/// grants exactly, and the XP-granting side it calls (<see cref="LevelController.GrantExp"/>) is covered
/// thoroughly below.
/// </summary>
public class LevelingTests
{
    private static readonly NpcTemplate Level5Mob = new(
        TemplateId: 992, Name: "TestMobL5", Level: 5,
        Stats: new Stats { Health = 10, AttackDamage = 1 });

    private static void Kill(TestServiceBundle bundle, NpcActor target, IActor attacker) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker, target.Health.MaxHp, onDamaged: target.Behavior.NotifyDamaged);

    [Fact]
    public void EffectiveStats_AtLevel1_EqualsBaseStatsUnchanged()
    {
        var template = new NpcTemplate(TemplateId: 1, Name: "X", Stats: new Stats { Health = 40, AttackDamage = 5 });

        Assert.Equal(40, template.EffectiveStats.Health);
        Assert.Equal(5, template.EffectiveStats.AttackDamage);
    }

    [Fact]
    public void EffectiveStats_AboveLevel1_AddsStatsPerLevelTimesLevelsAboveOne()
    {
        var template = new NpcTemplate(TemplateId: 1, Name: "X", Level: 4, // 3 levels above the Level-1 baseline
            Stats: new Stats { Health = 40, AttackDamage = 5 },
            StatsPerLevel: new Stats { Health = 10, AttackDamage = 2 });

        Assert.Equal(70, template.EffectiveStats.Health); // 40 + 10*3
        Assert.Equal(11, template.EffectiveStats.AttackDamage); // 5 + 2*3
    }

    [Fact]
    public async Task GrantExp_BelowThreshold_AccumulatesWithoutLevelingUp()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 50 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        bundle.Levels.GrantExp(player, 50);

        Assert.Equal(1, player.Level);
        Assert.Equal(50, player.Exp);
    }

    [Fact]
    public async Task GrantExp_CrossingThreshold_LevelsUpAndCarriesTheRemainder()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 50 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        bundle.Levels.GrantExp(player, 120); // 100 to reach level 2, 20 left over — not reset to 0

        Assert.Equal(2, player.Level);
        Assert.Equal(20, player.Exp);
    }

    [Fact]
    public async Task GrantExp_BigGrant_RollsOverMultipleLevelsInOneCall()
    {
        // Flat 100/level (ExpToLevelStep 0) for simple arithmetic.
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 0, ExpToLevelQuadratic = 0 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        bundle.Levels.GrantExp(player, 350); // 1->2->3->4 costs 300, 50 left, not enough for 4->5

        Assert.Equal(4, player.Level);
        Assert.Equal(50, player.Exp);
    }

    [Fact]
    public async Task GrantExp_AtMaxLevel_StopsAccumulatingAndNeverLevelsFurther()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 0, ExpToLevelQuadratic = 0, MaxLevel = 2 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        bundle.Levels.GrantExp(player, 1000);
        Assert.Equal(2, player.Level);
        var expAtCap = player.Exp;

        bundle.Levels.GrantExp(player, 1000); // already at MaxLevel — must be a full no-op
        Assert.Equal(2, player.Level);
        Assert.Equal(expAtCap, player.Exp);
    }

    [Fact]
    public void TheShippedCapIsFifteen_AndTheExpBarIsFullAtAndAboveIt()
    {
        var config = new LevelingConfig();
        Assert.Equal(15, config.MaxLevel);

        Assert.Equal((10, config.ExpToNextLevel(14)), config.ExpBar(14, 10));                       // below the cap: the real bar
        Assert.Equal((config.ExpToNextLevel(15), config.ExpToNextLevel(15)), config.ExpBar(15, 0)); // at the cap: full
        Assert.Equal((config.ExpToNextLevel(30), config.ExpToNextLevel(30)), config.ExpBar(30, 7)); // an old character above it: full too
        Assert.False(config.IsMaxLevel(14));
        Assert.True(config.IsMaxLevel(15));
    }

    [Fact]
    public async Task GrantExp_ReachingTheCapWithXpToSpare_DropsTheRemainder_AndSendsAFullBarWithMaxLevel()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 0, ExpToLevelQuadratic = 0, MaxLevel = 3 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var changes = new List<PlayerExpChanged>();
        bundle.Events.Subscribe<PlayerExpChanged>(changes.Add);

        bundle.Levels.GrantExp(player, 250); // 1->2->3 costs 200, 50 over the cap

        Assert.Equal(3, player.Level);
        Assert.Equal(0, player.Exp); // nothing stored at the cap
        var e = Assert.Single(changes);
        Assert.Equal((3, 100, 100, 3), (e.Level, e.Exp, e.ExpToNext, e.MaxLevel)); // full bar

        bundle.Levels.GrantExp(player, 99999); // a no-op, but the client is still told the truth
        Assert.Equal((3, 0), (player.Level, player.Exp));
        Assert.Equal(2, changes.Count);
        Assert.Equal((100, 100), (changes[1].Exp, changes[1].ExpToNext));

        var json = System.Text.Json.JsonSerializer.Serialize(PacketFactory.BuildExpPacket(e.Level, e.Exp, e.ExpToNext, e.MaxLevel));
        Assert.Equal("{\"type\":\"ExpUpdate\",\"payload\":{\"level\":3,\"exp\":100,\"expToNext\":100,\"maxLevel\":3}}", json);
    }

    [Fact]
    public async Task GrantExp_BelowTheCap_ReportsTheRealBarAndTheCap()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 0, ExpToLevelQuadratic = 0, MaxLevel = 3 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        PlayerExpChanged last = null;
        bundle.Events.Subscribe<PlayerExpChanged>(e => last = e);

        bundle.Levels.GrantExp(player, 30);

        Assert.Equal((1, 30, 100, 3), (last.Level, last.Exp, last.ExpToNext, last.MaxLevel));
    }

    [Fact]
    public async Task GrantExp_LevelUp_GrowsAndFullyRestoresHpAndMp()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 0, ExpToLevelQuadratic = 0, HpPerLevel = 20, MpPerLevel = 10 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var baseMaxHp = player.Health.MaxHp;
        var baseMaxMp = player.Mana.MaxMp;
        player.Health.Hp = 1; // damaged
        player.Mana.Mp = 0;

        bundle.Levels.GrantExp(player, 100);

        Assert.Equal(baseMaxHp + 20, player.Health.MaxHp);
        Assert.Equal(player.Health.MaxHp, player.Health.Hp); // level-up fully restores, not just grows the cap
        Assert.Equal(baseMaxMp + 10, player.Mana.MaxMp);
        Assert.Equal(player.Mana.MaxMp, player.Mana.Mp);
    }

    [Fact]
    public async Task GrantExp_PublishesExpChangedOncePerCall_AndLeveledUpOncePerLevelGained()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { BaseExpToLevel = 100, ExpToLevelStep = 0, ExpToLevelQuadratic = 0 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        var expChanges = 0;
        var levelUps = new List<int>();
        bundle.Events.Subscribe<PlayerExpChanged>(_ => expChanges++);
        bundle.Events.Subscribe<PlayerLeveledUp>(e => levelUps.Add(e.NewLevel));

        bundle.Levels.GrantExp(player, 250); // crosses two thresholds: 1->2 and 2->3

        Assert.Equal(1, expChanges); // one publish per GrantExp call, not one per level gained
        Assert.Equal(new[] { 2, 3 }, levelUps);
    }

    [Fact]
    public async Task NpcDeath_KilledByAPlayer_GrantsKillExpScaledByTheMonstersLevel()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { MonsterExpPerLevel = 10 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = 5; // the same level as the monster: no fade
        var npc = bundle.Npcs.Spawn(Level5Mob, PlayerController.DefaultSpawnPos);

        Kill(bundle, npc, player);

        Assert.Equal(50, player.Exp); // 10 * Level 5
    }

    [Fact]
    public async Task NpcDeath_KilledByAPlayer_CountsOneKill_AndOnlyTheKillersOwn()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Characters.AttachOrCreateAsync(2);
        var killer = bundle.Entities.GetPlayer(1);
        var bystander = bundle.Entities.GetPlayer(2);
        var counts = new List<int>();
        bundle.Events.Subscribe<PlayerExpChanged>(e => { if (e.Owner == killer) counts.Add(killer.Kills); });

        Kill(bundle, bundle.Npcs.Spawn(Level5Mob, PlayerController.DefaultSpawnPos), killer);
        Kill(bundle, bundle.Npcs.Spawn(Level5Mob, PlayerController.DefaultSpawnPos), killer);

        Assert.Equal((2, 0), (killer.Kills, bystander.Kills));
        Assert.Equal(new[] { 1, 2 }, counts); // already raised when the kill's XP event goes out: that event is what saves the count and re-checks the auto quests
    }

    // --- the curve and the level-gap fade ---------------------------------------------------------------

    [Fact]
    public void TheShippedCurve_CostsOneHundredPlusFiftyAndTwentyFiveSquaredPerLevelBeyondTheFirst()
    {
        var config = new LevelingConfig();

        Assert.Equal(new[] { 100, 175, 300, 475, 700, 975, 1300 }, Enumerable.Range(1, 7).Select(config.ExpToNextLevel));
        Assert.Equal(4975, config.ExpToNextLevel(14)); // the last level of the shipped cap of 15
        Assert.Equal(10, config.MonsterExpPerLevel);   // the curve rose, the pay per monster level did not
    }

    [Theory]
    [InlineData(0, 100)]
    [InlineData(1, 75)]
    [InlineData(2, 50)]
    [InlineData(3, 30)]
    [InlineData(4, 10)]
    [InlineData(5, 5)]
    [InlineData(6, 0)]
    [InlineData(7, 0)]
    [InlineData(60, 0)]
    public void KillExpPercent_IsOneFunctionOfTheGap_TheSameInBothDirections(int gap, int percent)
    {
        var config = new LevelingConfig();

        Assert.Equal(percent, config.KillExpPercent(gap));
        Assert.Equal(percent, config.KillExpPercent(-gap)); // a hero far above the monster fades exactly like a hero far below it
    }

    [Fact]
    public void KillExpPercent_ReadsTheConfiguredTable_AndAGapBeyondItPaysTheLastEntry()
    {
        var config = new LevelingConfig { KillExpPercentByGap = new[] { 100, 20 } };

        Assert.Equal(new[] { 100, 20, 20, 20 }, new[] { 0, 1, 2, 9 }.Select(config.KillExpPercent));
    }

    /// <summary>A kill of the level-1 nettle pays 10 / 7.5 / 5 / 3 / 1 / 0.5 / 0 XP at hero levels 1 to 7; two kills show the half points as whole ones.</summary>
    [Theory]
    [InlineData(1, 20)]
    [InlineData(2, 15)]
    [InlineData(3, 10)]
    [InlineData(4, 6)]
    [InlineData(5, 2)]
    [InlineData(6, 1)]
    [InlineData(7, 0)]
    public async Task ANettleKill_PaysTheFadedXpOfTheHeroLevel(int heroLevel, int twoKillsXp)
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = heroLevel;
        var nettle = new NpcTemplate(TemplateId: 991, Name: "TestNettle", Level: 1, Stats: new Stats { Health = 10 });

        bundle.Levels.GrantKillExp(player, nettle);
        bundle.Levels.GrantKillExp(player, nettle);

        Assert.Equal(heroLevel, player.Level); // none of these pays enough to level up
        Assert.Equal(twoKillsXp, player.Exp);
    }

    [Theory]
    [InlineData(1, 3, 15)] // a monster two levels above the hero: 30 XP at 50 %
    [InlineData(1, 7, 0)]  // six above: nothing
    [InlineData(5, 1, 1)]  // four below: 10 % of 10
    [InlineData(9, 3, 0)]  // six below
    public async Task TheFade_WorksInBothDirections(int heroLevel, int monsterLevel, int oneKillXp)
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = heroLevel;

        bundle.Levels.GrantKillExp(player, new NpcTemplate(TemplateId: 991, Name: "M", Level: monsterLevel, Stats: new Stats { Health = 10 }));

        Assert.Equal(oneKillXp, player.Exp);
    }

    [Fact]
    public async Task TheFractionAFadeLeaves_IsCarriedToTheNextKill_SoThePayIsExactOverTime()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = 2; // a level-1 monster pays 7.5 here
        var nettle = new NpcTemplate(TemplateId: 991, Name: "TestNettle", Level: 1, Stats: new Stats { Health = 10 });

        bundle.Levels.GrantKillExp(player, nettle);
        Assert.Equal((7, 50), (player.Exp, player.KillExpCarry));
        bundle.Levels.GrantKillExp(player, nettle);
        Assert.Equal((15, 0), (player.Exp, player.KillExpCarry));

        for (var i = 0; i < 4; i++) bundle.Levels.GrantKillExp(player, nettle);
        Assert.Equal(45, player.Exp); // six kills, six times 7.5
    }

    [Fact]
    public async Task AKillThatPaysNothing_StillPublishesTheXpEvent()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = 9; // six levels above a level-3 monster
        var seen = 0;
        bundle.Events.Subscribe<PlayerExpChanged>(_ => seen++);

        bundle.Levels.GrantKillExp(player, new NpcTemplate(TemplateId: 991, Name: "M", Level: 3, Stats: new Stats { Health = 10 }));

        Assert.Equal((0, 1), (player.Exp, seen)); // saving the kill count and re-checking the auto quests ride on this event
    }

    [Fact]
    public async Task QuestXp_IsNeverFaded_WhateverTheGapToTheQuest()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = 7;

        bundle.Levels.GrantExp(player, 40); // what a turn-in does: the quest's own number, as the quest says

        Assert.Equal(40, player.Exp);
    }

    [Fact]
    public void NpcDeath_KilledByAnotherNpc_NeverThrows_AndGrantsNoOneExp()
    {
        var bundle = TestServices.Build();
        var killer = bundle.Npcs.Spawn(Level5Mob, new Position(100, 100, 0));
        var victim = bundle.Npcs.Spawn(Level5Mob, new Position(100, 130, 0));

        Kill(bundle, victim, killer); // no PlayerActor anywhere in this fight — must not throw

        Assert.Equal(0, victim.Health.Hp);
    }
}
