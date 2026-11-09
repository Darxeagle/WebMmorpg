using System.Collections.Generic;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Passive out-of-combat HP regeneration (<see cref="HealthRegenController"/>), driven through the real
/// <see cref="GameLoop.CreateManual"/>/<see cref="GameLoop.AdvanceTicks"/> pipeline like <see cref="ManaRegenControllerTests"/>.
/// Default config: a sweep every 1000 ms (31 ticks at the 33 ms test tick), 8000 ms quiet needed (243 ticks), 2% of max HP per
/// second, at most one broadcast per 1000 ms. A fresh player has 100/100 HP, so 2% = 2 HP per sweep. Damage is applied
/// through <see cref="CombatController.ApplyDamage(GameEventBus, IActor, IActor, int, System.Action{IActor, int})"/> so the real
/// <see cref="ActorDamaged"/> event fires.
/// </summary>
public class HealthRegenTests
{
    private const int Sweep = 31;          // ticks per default 1000 ms sweep
    private const int QuietSweeps = 8;     // first sweep at which 243 quiet ticks have passed (8 * 31 = 248 >= 243)

    private static readonly NpcTemplate Dummy = new(TemplateId: 7311, Name: "RegenDummy", Stats: new Stats { Health = 100000, AttackDamage = 1 });

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> Setup(int hp = 50, int maxHp = 100, HealthRegenConfig config = null)
    {
        var bundle = TestServices.Build(healthRegenConfig: config);
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Health.MaxHp = maxHp;
        player.Health.Hp = hp;
        return (bundle, player);
    }

    private static void Hurt(TestServiceBundle bundle, PlayerActor player, int damage) => CombatController.ApplyDamage(bundle.Events, player, null, damage);

    [Fact]
    public void TheDefaults_AreTheOwnersNumbers()
    {
        var c = new HealthRegenConfig();
        Assert.Equal((1000L, 8000L, 0.02, 1000L), (c.SweepIntervalMs, c.QuietBeforeRegenMs, c.RegenFractionPerSecond, c.BroadcastIntervalMs));
    }

    [Fact]
    public async Task NothingRegeneratesUntilEightQuietSeconds_ThenTwoPercentOfMaxHpPerSecond()
    {
        var (bundle, player) = await Setup(hp: 100);
        using var _ = bundle;
        Hurt(bundle, player, 50); // 50/100 at tick 0
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(Sweep * (QuietSweeps - 1));
        Assert.Equal(50, player.Health.Hp);   // 217 ticks: still inside the quiet requirement

        bundle.Loop.AdvanceTicks(Sweep);
        Assert.Equal(52, player.Health.Hp);   // tick 248: 2% of 100

        bundle.Loop.AdvanceTicks(Sweep * 4);
        Assert.Equal(60, player.Health.Hp);   // +2 each following second
    }

    [Fact]
    public async Task APlayerWhoNeverFought_RegeneratesFromTheFirstSweep()
    {
        var (bundle, player) = await Setup(hp: 50);
        using var _ = bundle;
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(Sweep);

        Assert.Equal(52, player.Health.Hp);
    }

    [Fact]
    public async Task TakingDamage_RestartsTheQuietSpell_AndDropsAnyHalfFinishedBatch()
    {
        var (bundle, player) = await Setup(hp: 100);
        using var _ = bundle;
        Hurt(bundle, player, 50);
        bundle.HealthRegen.Start();
        bundle.Loop.AdvanceTicks(Sweep * QuietSweeps);
        Assert.Equal(52, player.Health.Hp);

        Hurt(bundle, player, 2);              // regen was running; one more hit
        Assert.Equal(50, player.Health.Hp);
        bundle.Loop.AdvanceTicks(Sweep * (QuietSweeps - 1));
        Assert.Equal(50, player.Health.Hp);   // quiet again for 8 s first
        bundle.Loop.AdvanceTicks(Sweep);
        Assert.Equal(52, player.Health.Hp);
    }

    [Fact]
    public async Task DealingDamage_AlsoRestartsTheQuietSpell()
    {
        var (bundle, player) = await Setup(hp: 50);
        using var _ = bundle;
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));
        bundle.HealthRegen.Start();
        bundle.Loop.AdvanceTicks(Sweep);
        Assert.Equal(52, player.Health.Hp);   // never fought: regenerating

        CombatController.ApplyDamage(bundle.Events, dummy, player, 5); // the player hits the dummy

        bundle.Loop.AdvanceTicks(Sweep * (QuietSweeps - 1));
        Assert.Equal(52, player.Health.Hp);
        bundle.Loop.AdvanceTicks(Sweep);
        Assert.Equal(54, player.Health.Hp);
    }

    [Fact]
    public async Task DamageWithNoAttacker_ADamageOverTimeTick_AlsoCounts()
    {
        var (bundle, player) = await Setup(hp: 60);
        using var _ = bundle;
        bundle.HealthRegen.Start();
        for (var i = 0; i < 12; i++) { Hurt(bundle, player, 1); bundle.Loop.AdvanceTicks(Sweep); } // a poison tick every second for 12 s
        Assert.Equal(48, player.Health.Hp);
    }

    [Fact]
    public async Task TheRateIsAFractionOfMaxHp_FractionsCarryOver()
    {
        var (bundle, player) = await Setup(hp: 10, maxHp: 130); // 2% of 130 = 2.6 per second
        using var _ = bundle;
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(Sweep * 5);

        Assert.Equal(10 + 13, player.Health.Hp); // 5 * 2.6 = 13 exactly, no rounding drift
    }

    [Fact]
    public async Task ADeadPlayer_DoesNotRegenerate()
    {
        var (bundle, player) = await Setup(hp: 0);
        using var _ = bundle;
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ActorHealed>(healed.Add);
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(Sweep * 20);

        Assert.Equal(0, player.Health.Hp);
        Assert.Empty(healed);
    }

    [Fact]
    public async Task AtFullHp_NothingHappens_AndNothingIsBroadcast()
    {
        var (bundle, player) = await Setup(hp: 100);
        using var _ = bundle;
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ActorHealed>(healed.Add);
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(Sweep * 20);

        Assert.Equal(100, player.Health.Hp);
        Assert.Empty(healed);
    }

    [Fact]
    public async Task TheLastTopUp_IsClampedAtMaxHp_AndBroadcastWithTheHpActuallyGained()
    {
        var (bundle, player) = await Setup(hp: 99);
        using var _ = bundle;
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ActorHealed>(healed.Add);
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(Sweep * 5);

        Assert.Equal(100, player.Health.Hp);
        var h = Assert.Single(healed);
        Assert.Equal((player, 1, 100, 100), (h.Actor, h.Amount, h.Hp, h.MaxHp));
    }

    [Fact]
    public async Task EachRegeneratingSecond_PublishesOneActorHealed_WithTheNewHp()
    {
        var (bundle, player) = await Setup(hp: 50);
        using var _ = bundle;
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ActorHealed>(healed.Add);
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(Sweep * 3);

        Assert.Equal(new[] { (2, 52), (2, 54), (2, 56) }, healed.ConvertAll(h => (h.Amount, h.Hp)));
    }

    [Fact]
    public async Task ASweepFasterThanTheBroadcastInterval_BatchesTheAmount()
    {
        // Sweep every 250 ms (8 ticks): 0.5 HP each, so a whole HP lands every second sweep (ticks 16, 32, 48 ...).
        // Broadcast interval 1000 ms (31 ticks): the first heal is announced at once, the next ones are held and sent together.
        var config = new HealthRegenConfig { SweepIntervalMs = 250, BroadcastIntervalMs = 1000, QuietBeforeRegenMs = 0 };
        var (bundle, player) = await Setup(hp: 50, config: config);
        using var _ = bundle;
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ActorHealed>(healed.Add);
        bundle.HealthRegen.Start();

        bundle.Loop.AdvanceTicks(48);

        Assert.Equal(53, player.Health.Hp);                                  // three whole HP in 48 ticks
        Assert.Equal(new[] { (1, 51), (2, 53) }, healed.ConvertAll(h => (h.Amount, h.Hp))); // tick 16 alone, then tick 48 with the held tick-32 HP
    }
}
