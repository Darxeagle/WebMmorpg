using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="BuffTickController"/> — the periodic sweep that actually drives
/// <see cref="UnitModel.FireDueTicks"/>/<see cref="UnitModel.BuffDurationsStep"/> for a live actor (see
/// that controller's own doc comment for why nothing did this before this task). Exercised through the
/// REAL server pipeline (<see cref="GameLoop.CreateManual"/>/<see cref="GameLoop.AdvanceTicks"/>, a real
/// <see cref="SkillsController"/> cast applying <c>arcane_mark</c>/<c>rallying_cry_buff</c>, and
/// <see cref="BuffTickController.Start"/>'s own self-rescheduling <see cref="TickScheduler"/> loop
/// actually ticking it) rather than calling <see cref="BuffTickController.SweepActor"/> directly, so these
/// tests prove the END-TO-END wiring, not just the already-covered-in-isolation engine mechanics (see
/// <see cref="BattleSystemFieryBladeTests"/>).
///
/// Every test overrides <see cref="BuffTickConfig.SweepIntervalMs"/> to exactly 1000ms so it lines up 1:1
/// with <c>arcane_mark</c>'s/every buff's <c>TickIntervalSeconds</c>=1.0s default — this makes "how many
/// sweeps have fired" and "how many ticks have fired" the same number for as long as a buff stays active,
/// keeping the tick-count arithmetic in each test's comments exactly verifiable (same rigor
/// <see cref="BattleSystemFieryBladeTests"/>' own comments use) rather than testing the production 250ms
/// interval's own timing — which is deliberately NOT load-bearing for correctness, see
/// <see cref="BuffTickConfig.SweepIntervalMs"/>'s own doc comment.
///
/// Every damage number is the exact StatValue arithmetic for a fresh player with no equipped weapon
/// (AttackDamage=0) and the baseline AbilityPower constant (<see cref="CombatController.PlayerBaseAbilityPower"/>
/// = 50), same convention <see cref="SkillCastTests"/>' own class comment documents. Sweep ticks quoted in
/// comments are absolute tick numbers counted from each test's own start (tick 0), assuming
/// <see cref="BuffTickController.Start"/> is always the very first thing called: with
/// SweepIntervalMs=1000 and the default 33ms tick length, <c>TickMath.ToTicks(1000, 33) == 31</c>
/// (ceil(1000/33)), so sweeps land at ticks 31, 62, 93, 124, 155, 186, 217, 248, ... — every 31 ticks,
/// forever, once started.
/// </summary>
public class BuffTickControllerTests
{
    private const int ArcaneMissiles = 8;
    private const int RallyingCry = 4;

    private static readonly NpcTemplate Dummy = new(
        TemplateId: 902, Name: "BuffTickTestDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    private static TestServiceBundle BuildWithOneSecondSweep() =>
        TestServices.Build(buffTickConfig: new BuffTickConfig { SweepIntervalMs = 1000 });

    [Fact]
    public async Task ArcaneMark_TicksTheCorrectNumberOfTimesForTheCorrectTotalDamage_ThenExpires()
    {
        using var bundle = BuildWithOneSecondSweep();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        // 10 units away (not exactly on top of the caster) — inside arcane_missiles' 450-unit range immediately,
        // and close enough that its own real-travel skillshot (see SkillshotController, ProjectileSpeed=500)
        // lands on its very FIRST step regardless of the exact small offset (SkillshotController.Launch fizzles
        // outright on a truly zero-length direction, which an exact-same-position dummy would trigger).
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 310, 0));

        BuffApplied applied = null;
        BuffExpired expired = null;
        bundle.Events.Subscribe<BuffApplied>(e => applied = e);
        bundle.Events.Subscribe<BuffExpired>(e => expired = e);

        bundle.BuffTicks.Start(); // first sweep scheduled for tick 31

        await bundle.Skills.HandleCastStartAsync(1, ArcaneMissiles, dummy.Id, null); // starts at tick 0; CastTimeMs=800 -> resolves (launches the skillshot) at ceil(800/33)=25 ticks
        bundle.Loop.AdvanceTicks(27); // -> tick 27: cast resolves at tick 25 (launching the shot), which then lands on its own first step 2 ticks later (StepIntervalMs=50 -> ceil(50/33)=2) — real travel time, not instant
        Assert.Equal(1000 - 50, dummy.Health.Hp); // hit: 25 + 50*AP/100, AP=50 (baseline, no staff) -> 25+25=50
        Assert.Equal(1, dummy.Battle.GetBuffStacks("arcane_mark"));
        Assert.Equal("arcane_mark", applied?.BuffId); // BuffApplied fired the instant the DoT landed
        Assert.Equal(1, applied?.Stacks);

        bundle.Loop.AdvanceTicks(4); // -> tick 31: sweep #1 (first sweep at/after apply-tick 27). TimeSinceLastTick 0+1.0=1.0 -> tick #1 fires
        Assert.Equal(1000 - 50 - 10, dummy.Health.Hp); // tick: 5 + 10*AP/100, AP=50 (caster's, snapshotted at apply time) -> 5+5=10 per tick
        Assert.Equal(1, dummy.Battle.GetBuffStacks("arcane_mark")); // remaining duration 6-1=5s -> still active

        for (var i = 0; i < 4; i++) bundle.Loop.AdvanceTicks(31); // -> ticks 62,93,124,155: sweeps #2-#5, ticks #2-#5 fire (remaining duration 4,3,2,1)
        Assert.Equal(1000 - 50 - 5 * 10, dummy.Health.Hp); // 5 ticks total so far
        Assert.Equal(1, dummy.Battle.GetBuffStacks("arcane_mark"));
        Assert.Null(expired); // remaining duration is exactly 1s, not yet <= 0

        bundle.Loop.AdvanceTicks(31); // -> tick 186: sweep #6. tick #6 fires FIRST (ticks-before-duration-decay, same order FighterModel.Step uses), THEN remaining 1-1=0 -> expires this same sweep
        Assert.Equal(1000 - 50 - 6 * 10, dummy.Health.Hp); // final: 890 — 6 ticks total, matches the buff's 6s duration / 1s TickIntervalSeconds exactly
        Assert.Equal(0, dummy.Battle.GetBuffStacks("arcane_mark"));
        Assert.Equal("arcane_mark", expired?.BuffId);
        Assert.Equal(dummy.Id, expired?.Actor.Id);

        bundle.Loop.AdvanceTicks(31); // -> tick 217: one more sweep after expiry — no further damage, the buff is simply gone
        Assert.Equal(1000 - 50 - 6 * 10, dummy.Health.Hp);
    }

    [Fact]
    public async Task RallyingCry_StatBonusReverts_OnceItsDurationNaturallyExpires()
    {
        using var bundle = BuildWithOneSecondSweep();
        await bundle.Characters.AttachOrCreateAsync(1);
        var caster = bundle.Entities.GetPlayer(1);

        bundle.BuffTicks.Start(); // first sweep at tick 31

        await bundle.Skills.HandleCastStartAsync(1, RallyingCry, null, null); // pure self-buff, CastTimeMs=0 -> resolves immediately
        Assert.Equal(20, caster.Battle.Stats.AttackDamage); // rallying_cry_buff's stats_base.attack_damage — no OnTick trigger, so BuffTickController only ever decays its duration, never damages anyone
        Assert.Equal(1, caster.Battle.GetBuffStacks("rallying_cry_buff"));

        bundle.Loop.AdvanceTicks(31 * 7); // -> tick 217: 7 sweeps have fired, remaining duration 8-7=1s -> still active
        Assert.Equal(20, caster.Battle.Stats.AttackDamage);
        Assert.Equal(1, caster.Battle.GetBuffStacks("rallying_cry_buff"));

        bundle.Loop.AdvanceTicks(31); // -> tick 248: sweep #8, remaining duration 1-1=0 -> expires
        Assert.Equal(0, caster.Battle.GetBuffStacks("rallying_cry_buff"));
        Assert.Equal(0, caster.Battle.Stats.AttackDamage); // reverted to BaseStats now that the buff is gone (OnBuffsChanged recomputes Stats from scratch every time a buff list changes)
    }

    [Fact]
    public async Task TwoBuffsAppliedAtDifferentMoments_EachTicksOnItsOwnIndependentSchedule()
    {
        using var bundle = BuildWithOneSecondSweep();
        await bundle.Characters.AttachOrCreateAsync(1); // caster A, (400,300)
        await bundle.Characters.AttachOrCreateAsync(2); // caster B — a DIFFERENT caster, so B's cast is never blocked by A's own 6000ms arcane_missiles cooldown
        // 10 units away from each caster (not exactly on top of it) — see ArcaneMark_TicksTheCorrectNumberOfTimesForTheCorrectTotalDamage_ThenExpires's
        // own comment: close enough that arcane_missiles' real-travel skillshot always lands on its first step,
        // but never a truly zero-length launch direction (which would fizzle outright). dummyA/dummyB are also
        // offset along DIFFERENT axes from each other (Y for A, X for B) — both A and B spawn at the identical
        // default (400,300), and a real skillshot hits whichever valid enemy it finds in its own flight path,
        // not specifically whoever was clicked, so two co-located dummies would make "which one actually got
        // hit" non-deterministic (A's shot could just as easily have struck B, since both are equally "in the
        // way" of a shot aimed at either).
        var dummyA = bundle.Npcs.Spawn(Dummy, new Position(400, 310, 0));
        var dummyB = bundle.Npcs.Spawn(Dummy, new Position(410, 300, 0));

        bundle.BuffTicks.Start(); // sweeps land at ticks 31, 62, 93, 124, 155, 186, 217, 248, ... — forever, regardless of when any given buff exists

        await bundle.Skills.HandleCastStartAsync(1, ArcaneMissiles, dummyA.Id, null); // starts tick 0, resolves (launches the skillshot) tick 25, which lands 2 ticks later -> arcane_mark applied to A at tick 27 (A's OWN TimeSinceLastTickSeconds starts accumulating from here)
        bundle.Loop.AdvanceTicks(31); // -> tick 31: sweep #1. A: TimeSince 0+1.0=1.0 -> A's tick #1 fires
        Assert.Equal(1000 - 50 - 10, dummyA.Health.Hp);

        bundle.Loop.AdvanceTicks(9); // -> tick 40: well before A's next sweep (62) — cast B now
        await bundle.Skills.HandleCastStartAsync(2, ArcaneMissiles, dummyB.Id, null); // starts tick 40, resolves (launches) tick 65, lands tick 67 -> arcane_mark applied to B at tick 67 (B's OWN TimeSinceLastTickSeconds starts accumulating from HERE, independently of A's)

        bundle.Loop.AdvanceTicks(22); // -> tick 62: sweep #2. A: tick #2 fires (its own unbroken cadence). B: shot hasn't even landed yet (lands tick 67 > 62) -> B doesn't exist yet, untouched
        Assert.Equal(1000 - 50 - 2 * 10, dummyA.Health.Hp);
        Assert.Equal(1000, dummyB.Health.Hp);

        bundle.Loop.AdvanceTicks(31); // -> tick 93: sweep #3.
                                       // A: tick #3 fires — continuing exactly the cadence it would have on its own, utterly unaffected by B's later arrival.
                                       // B: this is B's OWN first sweep at/after its apply-tick (67) — the previous sweep (62) was before B existed, so
                                       // TimeSince 0+1.0=1.0 -> B's tick #1 fires HERE, 26 ticks after B's OWN apply moment — not at tick 31/62 (before B
                                       // existed) and not on any cadence borrowed from A. This is the crux of "own independent schedule."
        Assert.Equal(1000 - 50 - 3 * 10, dummyA.Health.Hp);
        Assert.Equal(1000 - 50 - 10, dummyB.Health.Hp);

        bundle.Loop.AdvanceTicks(31 * 3); // -> tick 186: sweeps #4,#5,#6 (ticks 124,155,186).
                                            // A: ticks #4,#5,#6 fire; A's 6th tick coincides with A's OWN remaining duration hitting 0 -> A expires HERE (tick 186).
                                            // B: ticks #2,#3,#4 fire; B's remaining duration is only down to 6-4=2s -> still active.
        Assert.Equal(1000 - 50 - 6 * 10, dummyA.Health.Hp); // A: fully ticked out — 890
        Assert.Equal(0, dummyA.Battle.GetBuffStacks("arcane_mark")); // A expired
        Assert.Equal(1000 - 50 - 4 * 10, dummyB.Health.Hp); // B: only 4 of its own 6 ticks so far — 910
        Assert.Equal(1, dummyB.Battle.GetBuffStacks("arcane_mark")); // B still active — its OWN schedule is simply 40 ticks behind A's, never synced to it

        bundle.Loop.AdvanceTicks(31 * 2); // -> tick 248: sweeps #7,#8 (ticks 217,248). B: ticks #5,#6 fire; B's OWN remaining duration hits 0 here -> B
                                            // expires now, independently, 62 ticks after A did — proportional to B being applied 40 ticks after A plus each
                                            // buff's own polling-grid alignment slack, never forced onto A's completion tick.
        Assert.Equal(1000 - 50 - 6 * 10, dummyB.Health.Hp);
        Assert.Equal(0, dummyB.Battle.GetBuffStacks("arcane_mark"));
    }
}
