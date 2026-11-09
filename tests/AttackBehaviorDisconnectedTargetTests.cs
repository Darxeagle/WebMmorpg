using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Found while auditing <see cref="AttackBehavior"/>'s own <c>!_target.Destroyed</c> check
/// (<c>AttackBehavior.cs:80</c>) — one of the call sites BUGS.md's "IActor.Destroyed is never actually set
/// to true anywhere" entry names as "likely-affected but not individually confirmed." Tracing it further
/// turned up a distinct, more consequential gap in the same area: unlike that entry's own root cause (a
/// liveness flag that's never set), <em>this</em> one isn't gated by <c>.Destroyed</c> at all — it's that
/// nothing ever tells a fighting NPC its target simply disconnected.
///
/// <see cref="NpcBehaviorController.ForgetTarget"/> — the only mechanism that ever pops a fighting NPC's
/// <see cref="AttackBehavior"/> off the stack and resumes whatever it delegated from (see
/// <see cref="NpcBehaviorStack.ForgetTargetIfMatches"/>) — only ever runs in two places: reacting to
/// <see cref="ActorRespawned"/> (<see cref="NpcBehaviorController.OnActorRespawned"/>, covering "target died
/// and instantly respawned") and a direct call from <see cref="NpcController"/>'s own NPC-death handling
/// (covering "target [an NPC] died"). <see cref="PlayerController.RemoveActor"/> — the real disconnect/
/// character-switch removal path — publishes
/// <see cref="ActorDespawned"/> instead, which <see cref="NpcBehaviorController"/> never subscribes to at
/// all. So a player who disconnects WITHOUT dying first (the ordinary case — most disconnects aren't death)
/// leaves every NPC currently fighting them permanently stuck in <see cref="AttackBehavior"/>, targeting a
/// character that is now fully gone from <see cref="EntityRegistry"/> — never resuming
/// <see cref="WanderBehavior"/>/its job, forever. (Fixing the sibling ".Destroyed never set" bug would NOT
/// fix this on its own: <see cref="AttackBehavior"/> never reads <c>.Destroyed</c> to decide whether to call
/// <see cref="NpcBehaviorContext.Return"/> — only to gate its own periodic special-skill re-attempt.)
/// </summary>
public class AttackBehaviorDisconnectedTargetTests
{
    private static readonly NpcTemplate FighterDummy = new(
        TemplateId: 953, Name: "AttackBehaviorDisconnectDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    [Fact(Skip = "BUGS.md: NpcBehaviorController never reacts to ActorDespawned, so a plain disconnect (no death) never calls ForgetTarget — remove Skip once something clears a fighting NPC's target on ActorDespawned too.")]
    public async Task Npc_FightingAPlayerWhoDisconnectsWithoutDying_NeverResumesItsNormalBehavior()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var npc = bundle.Npcs.Spawn(FighterDummy, new Position(400, 350, 0));
        npc.Behavior.SetBehavior(new AttackBehavior(player), npc.BehaviorCtx); // already mid-fight, same as KnockbackTests' own setup

        Assert.True(npc.Behavior.IsFighting);
        Assert.True(npc.Behavior.IsTargeting(player));

        // Simulate a genuine disconnect (character logout/switch, NOT death) — the exact call the network
        // layer makes (WebSocketHandler -> CharacterService.DisconnectAsync -> PlayerController.Detach -> RemoveActor).
        // The player is still at full HP; nothing about this path ever publishes ActorDied/ActorRespawned.
        bundle.PlayerCtl.RemoveActor(1);
        Assert.Null(bundle.Entities.GetPlayer(1)); // confirms they're genuinely gone from the registry

        bundle.Loop.AdvanceTicks(1000); // comfortably past any scheduled skill-attempt/auto-attack cadence

        // Expected (once fixed): the NPC should have noticed its target vanished and resumed its normal
        // behavior (wandering/idle), the same way it already does for "target died" or "target respawned".
        Assert.False(npc.Behavior.IsFighting, "expected the NPC to drop a target that disconnected, same as it already does for a target that died or respawned");
        // Actual (bug): still latched onto the same now-nonexistent player, forever.
        Assert.True(npc.Behavior.IsTargeting(player));
    }
}
