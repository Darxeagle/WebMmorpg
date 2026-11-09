using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers whether a skill's cooldown reservation survives the actor object being torn down and rebuilt for
/// the same character — the shape every real disconnect+reconnect and every character-switch goes through
/// (<see cref="PlayerController.RemoveActor"/> then a fresh <see cref="CharacterService.AttachOrCreateAsync"/>
/// for the same <c>characterId</c>, exactly as <c>WebSocketHandler</c>'s <c>SelectCharacter</c> handler and its
/// disconnect path both do). See BUGS.md — "A skill's cooldown is stored keyed by the live actor object, not
/// the character — reconnecting or switching characters resets every cooldown to ready".
/// </summary>
public class SkillCooldownReconnectTests
{
    private const int HeroicStrike = 1;

    private static readonly NpcTemplate Dummy = new(
        TemplateId: 901, Name: "CooldownReconnectDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    [Fact(Skip = "BUG: SkillsController._cooldownEndTick is keyed by the IActor object reference, which is a fresh PlayerActor every reconnect/character-switch — see BUGS.md")]
    public async Task HeroicStrike_ReconnectingMidCooldown_StillRespectsTheOutstandingCooldown()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Equal(970, dummy.Health.Hp); // first cast landed: 1000-30, 3000ms cooldown now reserved

        // Simulate an ordinary disconnect+reconnect (or character-switch-away-and-back) for the SAME
        // character id, with no ticks advanced — still deep inside the 3000ms cooldown window. This is
        // exactly what a socket close (CharacterService.DisconnectAsync -> PlayerController.RemoveActor) + AttachOrCreateAsync do for real, per
        // WebSocketHandler's SelectCharacter handler and its disconnect path.
        bundle.PlayerCtl.RemoveActor(1);
        Assert.Null(bundle.Entities.GetPlayer(1)); // genuinely evicted, not just logically "away"
        await bundle.Characters.AttachOrCreateAsync(1); // fresh PlayerActor object, same characterId

        CastInterrupted interrupted = null;
        bundle.Events.Subscribe<CastInterrupted>(e => interrupted = e);
        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);

        // Expected: the character's own cooldown is still outstanding, so this re-cast should be rejected
        // exactly like SkillCastTests.HeroicStrike_CooldownGatesASecondCast's immediate-recast case.
        Assert.Equal(970, dummy.Health.Hp); // no second hit
        Assert.Equal("cooldown", interrupted?.Reason);
    }
}
