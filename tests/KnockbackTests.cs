using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the knockback/displacement mechanic proposed by the location-designer agent for Gravetide
/// Lighthouse's cliff-edge geography: a landed hit from an <see cref="NpcTemplate"/> with
/// <see cref="NpcTemplate.KnockbackDistance"/> set physically shoves the target away from the attacker,
/// instantly (not a walk request) — see <see cref="MovementController.Knockback"/>, applied on every landed
/// hit via <see cref="CombatController.ApplyOnHitEffects"/>. Synthetic NPC templates, same "local
/// template, no GameData dependency" approach <see cref="SwingCombatTests"/>/<see cref="RootEffectTests"/>
/// already use.
/// </summary>
public class KnockbackTests
{
    private static readonly NpcTemplate KnockingMeleeDummy = new(
        TemplateId: 601, Name: "KnockingMeleeDummy",
        Params: new NpcParams(KnockbackDistance: 40),
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    private static readonly NpcTemplate NonKnockingMeleeDummy = new(
        TemplateId: 602, Name: "NonKnockingMeleeDummy", Stats: new Stats { Health = 1000, AttackDamage = 1 });

    private static readonly NpcTemplate KnockingRangedDummy = new(
        TemplateId: 603, Name: "KnockingRangedDummy",
        Params: new NpcParams(IsRanged: true, AttackRange: 1000, KnockbackDistance: 40),
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    // NPC windup/recovery now always comes from the real auto_attack_melee/ranged row (400ms/400ms) times
    // the attacker's own AttackSpeedMultiplier (1.0, default, for every dummy here) — see
    // CombatController.ResolveSwingTiming; this config can no longer shorten it for test speed.
    private static CombatConfig FastConfig(double range = 100) => new()
    {
        MinDamage = 1, MaxDamage = 1, AttackRange = range, RangedProjectileSpeed = 500
    };

    [Fact]
    public async Task MeleeHit_WithKnockbackDistance_ShovesTargetAwayFromTheAttacker()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var startPos = player.Position;
        var attacker = bundle.Npcs.Spawn(KnockingMeleeDummy, new Position(startPos.X - 50, startPos.Y, 0)); // west of the player, within the 100-unit range
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(15); // past the 400ms/13-tick windup's hit-frame

        var moved = CombatController.Distance(startPos, player.Position);
        Assert.True(moved > 30, $"expected a meaningful shove, only moved {moved}"); // ~40 units, allowing slack for rounding/wall-clip
        Assert.True(player.Position.X > startPos.X); // shoved east — away from the attacker to the west
    }

    [Fact]
    public async Task MeleeHit_WithNoKnockbackDistance_LeavesThePositionUnchanged()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var startPos = player.Position;
        var attacker = bundle.Npcs.Spawn(NonKnockingMeleeDummy, new Position(startPos.X - 50, startPos.Y, 0));
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(15);

        Assert.Equal(startPos, player.Position); // zero regression — the default (KnockbackDistance: 0) never touches this
    }

    [Fact]
    public async Task RangedHit_WithKnockbackDistance_AlsoShovesTheTargetOnImpact()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig(range: 1000));
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var startPos = player.Position;
        var attacker = bundle.Npcs.Spawn(KnockingRangedDummy, new Position(startPos.X - 200, startPos.Y, 0));
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(40); // past windup + hit-frame launch, plus at least one 100ms projectile step to resolve impact

        var moved = CombatController.Distance(startPos, player.Position);
        Assert.True(moved > 30, $"expected a meaningful shove, only moved {moved}");
        Assert.True(player.Position.X > startPos.X); // shoved east, away from the attacker to the west
    }
}
