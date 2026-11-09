using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="ManaRegenController"/> — the passive-regen driver <see cref="ManaState"/>'s own doc
/// comment used to flag as missing. Exercised through the real <see cref="GameLoop.CreateManual"/>/
/// <see cref="GameLoop.AdvanceTicks"/> pipeline (same style <see cref="BuffTickControllerTests"/> uses for
/// its own sweep) driving <see cref="ManaRegenController.Start"/>'s self-rescheduling <see cref="TickScheduler"/>
/// loop directly, rather than calling a private per-actor sweep method — unlike <see cref="BuffTickController.SweepActor"/>,
/// this controller exposes no such hook, and the sweep body is trivial enough that end-to-end coverage is
/// the natural level here. Every test uses the default <see cref="ManaRegenConfig"/> (SweepIntervalMs=1000,
/// RegenPerSecond=2) and <see cref="PlayerService.LoadAsync"/>'s own default fresh-player Mp=100/MaxMp=100,
/// so a sweep lands at tick 31 (ceil(1000/33) — the same math <see cref="BuffTickControllerTests"/>' own
/// class comment documents for its 1000ms sweep).
/// </summary>
public class ManaRegenControllerTests
{
    [Fact]
    public async Task Sweep_RegensMana_OverRealElapsedTicks()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Mana.Mp = 50; // well below MaxMp (100)

        bundle.ManaRegen.Start(); // first sweep scheduled for tick 31
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33)); // -> tick 31: sweep #1

        Assert.Equal(52, player.Mana.Mp); // default RegenPerSecond=2, one sweep elapsed
    }

    [Fact]
    public async Task Sweep_StopsExactlyAtMaxMp_NeverExceedsIt()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Mana.Mp = 99; // one point shy of MaxMp (100) — a single 2-point sweep would overshoot if uncapped

        bundle.ManaRegen.Start();
        for (var i = 0; i < 10; i++) bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33)); // far more sweeps than needed to fill 1 point

        Assert.Equal(100, player.Mana.Mp); // capped at MaxMp — never exceeded despite 10 sweeps' worth of regen
    }

    [Fact]
    public async Task Sweep_PublishesManaChanged_WithCorrectValues_WhenItActuallyRegens()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Mana.Mp = 50;

        ManaChanged changed = null;
        bundle.Events.Subscribe<ManaChanged>(e => changed = e);

        bundle.ManaRegen.Start();
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33));

        Assert.NotNull(changed);
        Assert.Equal(player, changed.Owner);
        Assert.Equal(52, changed.Mp);
        Assert.Equal(100, changed.MaxMp);
    }

    [Fact]
    public async Task Sweep_DoesNotPublishManaChanged_OnASweepWhereManaWasAlreadyFull()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Mana.Mp = 99; // one sweep (capped at MaxMp) fills it back to exactly 100

        bundle.ManaRegen.Start();
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33)); // sweep #1: 99 -> 100, fires ManaChanged
        Assert.Equal(100, player.Mana.Mp);

        var changeCount = 0;
        bundle.Events.Subscribe<ManaChanged>(_ => changeCount++); // subscribe only now, already full — sweep #1's own event is not counted here
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33)); // sweep #2: already at MaxMp, nothing to do

        Assert.Equal(0, changeCount); // no event published for a sweep that changed nothing
    }
}
