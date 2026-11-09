using System.Collections.Generic;
using Xunit;

/// <summary>
/// A landed dash takes the "charging" buff off at once; the clients must be told (BuffExpired), or the client's buff model
/// keeps showing Charging for good and its joystick stays silent (the owner's "after charge the stick does not work until I re-enter").
/// </summary>
public class ChargeBuffExpiredTests
{
    private static readonly NpcTemplate Target = new(
        TemplateId: 953, Name: "ChargeBuffExpiredTarget",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    [Fact]
    public async System.Threading.Tasks.Task ChargeTowardTarget_Arrival_PublishesBuffExpiredForCharging()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var target = bundle.Npcs.Spawn(Target, new Position(player.Position.X, player.Position.Y + 200, 0));

        var expired = new List<string>();
        bundle.Events.Subscribe<BuffExpired>(e => { if (ReferenceEquals(e.Actor, player)) expired.Add(e.BuffId); });
        var arrived = false;

        bundle.MovementCtl.ChargeTowardTarget(player, target, speed: 500, standoff: 50, maxTravel: 300, onArrived: _ => arrived = true, onFizzle: () => { });
        Assert.True(player.Battle.ActiveBuffs.ContainsKey("charging"));

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1500, 33));

        Assert.True(arrived);
        Assert.False(player.Battle.ActiveBuffs.ContainsKey("charging"));
        Assert.Contains("charging", expired);
    }

    [Fact]
    public async System.Threading.Tasks.Task KnockbackTimed_Landing_PublishesBuffExpiredForKnockedBack()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        var expired = new List<string>();
        bundle.Events.Subscribe<BuffExpired>(e => { if (ReferenceEquals(e.Actor, player)) expired.Add(e.BuffId); });

        bundle.MovementCtl.KnockbackTimed(player, new Position(player.Position.X, player.Position.Y - 50, 0), distance: 100, speed: 500);
        Assert.True(player.Battle.ActiveBuffs.ContainsKey("knocked_back"));

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1500, 33));

        Assert.False(player.Battle.ActiveBuffs.ContainsKey("knocked_back"));
        Assert.Contains("knocked_back", expired);
    }

    /// <summary>The rule behind both bugs: a buff leaves an actor only through EffectsController.RemoveBuff or MovementController.RemoveStatusBuff, which tell the clients.</summary>
    [Fact]
    public void NoBuffIsRemovedSilently_OnlyTheTwoPublishingHelpersApplyRemoveBuffEffect()
    {
        var root = System.IO.Directory.GetCurrentDirectory();
        while (root != null && !System.IO.Directory.Exists(System.IO.Path.Combine(root, "server", "src"))) root = System.IO.Path.GetDirectoryName(root);
        Assert.NotNull(root);

        var offenders = new List<string>();
        foreach (var file in System.IO.Directory.GetFiles(System.IO.Path.Combine(root, "server", "src"), "*.cs", System.IO.SearchOption.AllDirectories))
        {
            var name = System.IO.Path.GetFileName(file);
            if (name is "EffectsController.cs" or "MovementController.cs") continue; // the two helpers live here (the test below counts them)
            foreach (var line in System.IO.File.ReadLines(file))
                if (line.Contains("new RemoveBuffEffect") && !line.TrimStart().StartsWith("//") && !line.TrimStart().StartsWith("///")) { offenders.Add(name); break; }
        }
        Assert.Empty(offenders);

        var movement = System.IO.File.ReadAllLines(System.IO.Path.Combine(root, "server", "src", "Gameplay", "Controllers", "MovementController.cs"));
        var inMovement = 0;
        foreach (var line in movement) if (line.Contains("new RemoveBuffEffect") && !line.TrimStart().StartsWith("//")) inMovement++;
        Assert.Equal(1, inMovement); // only RemoveStatusBuff
    }
}
