using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Death must hand back a clean slate: <see cref="PlayerController.HandleDeath"/> and <see cref="NpcController"/>'s death
/// handling clear <c>actor.Battle.ActiveBuffs</c> (via <see cref="EffectsController.ClearAllBuffs"/>), so a buff active at the
/// moment of death (Root/Fear/Slow/a DoT/a plain stat buff) does not survive into the respawned actor's next life. For a
/// movement-locking buff (see <see cref="MovementController.ClaimsMovementControl"/>) this is player-visible: a character that
/// died while Rooted or Feared used to respawn stuck in place until the stale buff's original duration ran out. Fixed for the
/// onboarding work (DECISIONS D13); these two facts were Skipped as a known bug before that.
/// </summary>
public class RespawnBuffClearingTests
{
    [Fact]
    public async Task Player_DyingWhileRooted_IsNoLongerRootedAfterRespawn_AndCanMoveAgain()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        // Root the player for far longer than this test runs — the point is it's still well within its
        // duration (hasn't naturally expired) at the moment of death.
        player.Battle.ApplyEffectSingle(new BuffEffect { BuffId = "root", Duration = new StatValue(10f), Power = new StatValue(1) }, 1f, bundle.BattleCtx);
        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Root));

        var result = await bundle.Combat.ApplyDamageAsync(attackerId: 999, characterId: 1, damage: 1000);
        Assert.True(result!.Value.isDead);
        Assert.Equal(100, bundle.Combat.GetHp(1)); // instant respawn, full HP — see CombatServiceTests' own equivalent

        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Root)); // a fresh life shouldn't still carry the old one

        var startPos = player.Position;
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(startPos.X + 100, startPos.Y, 0));
        Assert.True(player.Movement.IsMoving); // the actual gameplay symptom: a stale Root leaves the respawned player stuck forever
    }

    [Fact]
    public async Task Npc_DyingWithAnActiveBuff_LosesItOnRespawn()
    {
        using var bundle = TestServices.Build();
        var dummy = new NpcTemplate(TemplateId: 9001, Name: "RespawnBuffDummy", Stats: new Stats { Health = 100, AttackDamage = 1 });
        var npc = bundle.Npcs.Spawn(dummy, new Position(400, 300, 0));

        npc.Battle.ApplyEffectSingle(new BuffEffect { BuffId = "root", Duration = new StatValue(10f), Power = new StatValue(1) }, 1f, bundle.BattleCtx);
        Assert.True(npc.Battle.HasStatusEffect(StatusEffectKind.Root));

        var result = await bundle.Combat.ApplyDamageAsync(attackerId: 999, characterId: npc.Id, damage: 1000);
        Assert.True(result!.Value.isDead);

        bundle.Loop.AdvanceTicks(700); // past NpcController.DefaultRespawnMs (20s)
        Assert.Equal(100, npc.Health.Hp); // confirm the scheduled respawn actually ran

        Assert.False(npc.Battle.HasStatusEffect(StatusEffectKind.Root)); // a fresh life shouldn't still carry the old one
    }
}
