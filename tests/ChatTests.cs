using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="ChatController"/>'s validation/rate-limit policy directly. Proximity DELIVERY itself
/// (only players within <see cref="SpatialGridController"/>'s view square of the sender receive the
/// resulting <c>ChatReceived</c> packet) goes through <see cref="ConnectionManager.SendToNearbyJsonAsync"/> —
/// the exact same mechanism <see cref="GameEventBroadcaster"/> already uses for movement/combat broadcasts,
/// proven generically elsewhere — so these tests only need to confirm <see cref="ChatMessageSent"/> carries
/// the sender's own position/map (what <see cref="GameEventBroadcaster"/> routes off), not re-derive the
/// whole WebSocket delivery pipeline.
/// </summary>
public class ChatTests
{
    [Fact]
    public async Task Send_ValidMessage_PublishesChatMessageSentWithTrimmedText()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        ChatMessageSent sent = null;
        bundle.Events.Subscribe<ChatMessageSent>(e => sent = e);

        var ok = bundle.ChatCtl.Send(player, "  Привет, мир!  ");

        Assert.True(ok);
        Assert.NotNull(sent);
        Assert.Equal(player.Id, sent.Sender.Id);
        Assert.Equal("Привет, мир!", sent.Text);
        Assert.Equal(player.MapId, sent.Sender.MapId);
        Assert.Equal(player.Position, sent.Sender.Position);
    }

    [Fact]
    public async Task Send_EmptyOrWhitespace_IsANoOp()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        var received = 0;
        bundle.Events.Subscribe<ChatMessageSent>(_ => received++);

        Assert.False(bundle.ChatCtl.Send(player, ""));
        Assert.False(bundle.ChatCtl.Send(player, "   "));
        Assert.False(bundle.ChatCtl.Send(player, null));
        Assert.Equal(0, received);
    }

    [Fact]
    public async Task Send_LongerThanMaxLength_IsClampedNotRejected()
    {
        using var bundle = TestServices.Build(chatConfig: new ChatConfig { MaxMessageLength = 10 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        ChatMessageSent sent = null;
        bundle.Events.Subscribe<ChatMessageSent>(e => sent = e);

        var ok = bundle.ChatCtl.Send(player, "this message is definitely longer than ten characters");

        Assert.True(ok);
        Assert.Equal("this messa", sent.Text); // clamped to MaxMessageLength (10), not dropped entirely
    }

    [Fact]
    public async Task Send_TwiceWithinCooldown_SecondIsSuppressed_ThenAllowedOnceCooldownElapses()
    {
        using var bundle = TestServices.Build(chatConfig: new ChatConfig { CooldownMs = 100 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        var received = 0;
        bundle.Events.Subscribe<ChatMessageSent>(_ => received++);

        Assert.True(bundle.ChatCtl.Send(player, "first"));
        Assert.Equal(1, received);

        Assert.False(bundle.ChatCtl.Send(player, "too soon")); // still within the 100ms cooldown
        Assert.Equal(1, received);

        bundle.Loop.AdvanceTicks(10); // 10 * 33ms = 330ms, past the 100ms cooldown
        Assert.True(bundle.ChatCtl.Send(player, "second"));
        Assert.Equal(2, received);
    }

    [Fact]
    public async Task Send_TwoDifferentSenders_AreNotRateLimitedAgainstEachOther()
    {
        using var bundle = TestServices.Build(chatConfig: new ChatConfig { CooldownMs = 100 });
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Characters.AttachOrCreateAsync(2);
        var p1 = bundle.Entities.GetPlayer(1);
        var p2 = bundle.Entities.GetPlayer(2);

        Assert.True(bundle.ChatCtl.Send(p1, "hi from p1"));
        Assert.True(bundle.ChatCtl.Send(p2, "hi from p2")); // p1's own cooldown must not block p2
    }
}
