using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// Using a bag item (<see cref="ItemUseController"/>): the heal and its clamp, stack consumption, every refusal, the shared
/// cooldown groups, persistence of the changed bag, and the wire shapes (<c>ItemUsed</c>, <c>ItemUseRejected</c>,
/// <c>ActorHealed</c>, <c>Inventory.use</c>) including who receives them. Real shipped content: Health Potion (50 HP, 15 s
/// group "potion") and Orchard Apple (15 HP, 5 s group "food"), found by NAME so a content rebuild does not break the ids.
/// The player starts at 100/100 HP (<see cref="PlayerService.LoadAsync"/>'s default).
/// </summary>
public class ItemUseTests
{
    private static readonly int Potion = HearthData.Item("Health Potion").TemplateId;
    private static readonly int Apple = HearthData.Item("Orchard Apple").TemplateId;
    private static readonly int Sword = HearthData.Item("Short Sword").TemplateId;
    private static readonly int PlainStackable = HearthData.Items.First(i => i.Stackable && i.Params == null && i.EquipSlot == null).TemplateId;

    private static readonly NpcTemplate Dummy = new(TemplateId: 7301, Name: "ItemUseDummy", Stats: new Stats { Health = 100000, AttackDamage = 1 });

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> Setup(int hp = 40)
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Health.Hp = hp;
        return (bundle, player);
    }

    private static ItemInstance Give(TestServiceBundle bundle, PlayerActor player, int templateId, int count) => bundle.InventoryCtl.AddItem(player, templateId, count);

    private static int CountOf(PlayerActor player, int templateId) => player.Inventory.Items.Where(i => i.TemplateId == templateId).Sum(i => i.Count);

    private static string Wire(object packet) => JsonSerializer.Serialize(packet);

    /// <summary>Ticks a cooldown of <paramref name="ms"/> lasts at the test clock's tick length.</summary>
    private static int Ticks(TestServiceBundle bundle, long ms) => (int)TickMath.ToTicks(ms, bundle.Loop.Clock.TickLengthMs);

    // ---- the heal ---------------------------------------------------------------------------------------------------

    [Fact]
    public async Task UsePotion_HealsAndConsumesExactlyOneOfTheStack_AndPublishesItemUsedAndActorHealed()
    {
        var (bundle, player) = await Setup(hp: 40);
        using var _ = bundle;
        var stack = Give(bundle, player, Potion, 3);
        var used = new List<ItemUsed>();
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ItemUsed>(used.Add);
        bundle.Events.Subscribe<ActorHealed>(healed.Add);

        Assert.True(bundle.ItemUse.TryUse(player, stack.Id));

        Assert.Equal(90, player.Health.Hp);
        Assert.Equal(2, stack.Count);
        var u = Assert.Single(used);
        Assert.Equal(stack.Id, u.ItemInstanceId);
        Assert.Equal(Potion, u.Template.TemplateId);
        Assert.Equal(15000, u.CooldownMs);
        Assert.Equal("potion", u.CooldownGroup);
        Assert.Equal(50, u.Healed);
        var h = Assert.Single(healed);
        Assert.Equal((player, 50, 90, 100), (h.Actor, h.Amount, h.Hp, h.MaxHp));
    }

    [Fact]
    public async Task UsePotion_NearMaxHp_ClampsAtMax_AndReportsTheHpActuallyGained()
    {
        var (bundle, player) = await Setup(hp: 80);
        using var _ = bundle;
        var stack = Give(bundle, player, Potion, 1);
        ActorHealed healed = null;
        ItemUsed used = null;
        bundle.Events.Subscribe<ActorHealed>(e => healed = e);
        bundle.Events.Subscribe<ItemUsed>(e => used = e);

        Assert.True(bundle.ItemUse.TryUse(player, stack.Id));

        Assert.Equal(100, player.Health.Hp);
        Assert.Equal(20, healed.Amount);
        Assert.Equal(20, used.Healed);
        Assert.Equal(100, healed.Hp);
    }

    [Fact]
    public void HealAmount_IsFlatPlusAFractionOfMaxHp_RoundedDown()
    {
        Assert.Equal(50, ItemUseController.HealAmount(new ItemParams(HealHp: 50), 140));
        Assert.Equal(35, ItemUseController.HealAmount(new ItemParams(HealPct: 0.25), 140));
        Assert.Equal(60, ItemUseController.HealAmount(new ItemParams(HealHp: 25, HealPct: 0.25), 140));
        Assert.Equal(0, ItemUseController.HealAmount(new ItemParams(), 140));
    }

    [Fact]
    public async Task UsingTheLastOfAStack_RemovesTheStackFromTheBag()
    {
        var (bundle, player) = await Setup();
        using var _ = bundle;
        var stack = Give(bundle, player, Potion, 1);

        Assert.True(bundle.ItemUse.TryUse(player, stack.Id));

        Assert.DoesNotContain(player.Inventory.Items, i => i.TemplateId == Potion);
    }

    [Fact]
    public async Task UseItemAsync_GoesThroughTheLoop_AndTheInventoryIsResentByTheRemoval()
    {
        var (bundle, player) = await Setup();
        using var _ = bundle;
        var stack = Give(bundle, player, Apple, 2);
        var removed = new List<ItemRemoved>();
        bundle.Events.Subscribe<ItemRemoved>(removed.Add);

        await bundle.Inventory.UseItemAsync(1, stack.Id);

        Assert.Equal(55, player.Health.Hp);
        var r = Assert.Single(removed);
        Assert.Equal((stack.Id, 1), (r.ItemInstanceId, r.Count));
    }

    // ---- refusals ---------------------------------------------------------------------------------------------------

    private static (List<ItemUseRejected> rejected, List<ItemUsed> used, List<ActorHealed> healed) Watch(TestServiceBundle bundle)
    {
        var rejected = new List<ItemUseRejected>();
        var used = new List<ItemUsed>();
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ItemUseRejected>(rejected.Add);
        bundle.Events.Subscribe<ItemUsed>(used.Add);
        bundle.Events.Subscribe<ActorHealed>(healed.Add);
        return (rejected, used, healed);
    }

    [Fact]
    public async Task AtFullHp_IsRefused_NothingIsConsumed_AndNoCooldownStarts()
    {
        var (bundle, player) = await Setup(hp: 100);
        using var _ = bundle;
        var stack = Give(bundle, player, Potion, 2);
        var (rejected, used, healed) = Watch(bundle);

        Assert.False(bundle.ItemUse.TryUse(player, stack.Id));

        Assert.Equal(ItemUseController.ReasonFullHp, Assert.Single(rejected).Reason);
        Assert.Equal(stack.Id, rejected[0].ItemInstanceId);
        Assert.Equal(2, stack.Count);
        Assert.Empty(used);
        Assert.Empty(healed);
        Assert.Empty(player.ItemCooldownEndTick);

        player.Health.Hp = 10; // hurt now: the refusal left no cooldown behind
        Assert.True(bundle.ItemUse.TryUse(player, stack.Id));
    }

    [Fact]
    public async Task ADeadPlayer_CannotUseAnItem()
    {
        var (bundle, player) = await Setup(hp: 0);
        using var _ = bundle;
        var stack = Give(bundle, player, Potion, 1);
        var (rejected, _, _) = Watch(bundle);

        Assert.False(bundle.ItemUse.TryUse(player, stack.Id));

        Assert.Equal(ItemUseController.ReasonDead, Assert.Single(rejected).Reason);
        Assert.Equal(1, stack.Count);
        Assert.Equal(0, player.Health.Hp);
    }

    [Fact]
    public async Task AnEquippedItem_AndAnItemWithNoUseEffect_AreRefusedAsNotUsable()
    {
        var (bundle, player) = await Setup();
        using var _ = bundle;
        var sword = Give(bundle, player, Sword, 1);
        Assert.True(bundle.InventoryCtl.EquipItem(player, sword.Id));
        var brick = Give(bundle, player, PlainStackable, 3);
        var (rejected, used, _) = Watch(bundle);

        Assert.False(bundle.ItemUse.TryUse(player, sword.Id));  // equipped (and equipment is never usable)
        Assert.False(bundle.ItemUse.TryUse(player, brick.Id));  // stackable but no Params

        Assert.Equal(new[] { ItemUseController.ReasonNotUsable, ItemUseController.ReasonNotUsable }, rejected.Select(r => r.Reason));
        Assert.Empty(used);
        Assert.Equal(3, brick.Count);
        Assert.Equal(40, player.Health.Hp);
    }

    [Fact]
    public async Task AnEquippableItemThatIsSomehowInTheBagUnequipped_IsStillNotUsable()
    {
        var (bundle, player) = await Setup();
        using var _ = bundle;
        var sword = Give(bundle, player, Sword, 1); // in the bag, not equipped: no Params -> notUsable
        var (rejected, _, _) = Watch(bundle);

        Assert.False(bundle.ItemUse.TryUse(player, sword.Id));

        Assert.Equal(ItemUseController.ReasonNotUsable, Assert.Single(rejected).Reason);
    }

    [Fact]
    public async Task AnUnknownItemId_IsIgnoredSilently()
    {
        var (bundle, player) = await Setup();
        using var _ = bundle;
        Give(bundle, player, Potion, 1);
        var (rejected, used, healed) = Watch(bundle);

        Assert.False(bundle.ItemUse.TryUse(player, 424242));

        Assert.Empty(rejected);
        Assert.Empty(used);
        Assert.Empty(healed);
        Assert.Equal(40, player.Health.Hp);
    }

    // ---- cooldowns --------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Cooldown_RefusesUntilItHasElapsed_ThenAllowsAgain()
    {
        var (bundle, player) = await Setup(hp: 10);
        using var _ = bundle;
        var stack = Give(bundle, player, Potion, 5);
        Assert.True(bundle.ItemUse.TryUse(player, stack.Id)); // 60
        var (rejected, _, _) = Watch(bundle);

        bundle.Loop.AdvanceTicks(Ticks(bundle, 15000) - 1);
        Assert.False(bundle.ItemUse.TryUse(player, stack.Id));
        Assert.Equal(ItemUseController.ReasonCooldown, Assert.Single(rejected).Reason);
        Assert.Equal(4, stack.Count);
        Assert.Equal(60, player.Health.Hp);

        bundle.Loop.AdvanceTicks(1);
        Assert.True(bundle.ItemUse.TryUse(player, stack.Id));
        Assert.Equal(100, player.Health.Hp);
        Assert.Equal(3, stack.Count);
    }

    [Fact]
    public async Task ASharedCooldownGroup_BlocksAnotherStackOfTheSameGroup_ButNotADifferentGroup()
    {
        var (bundle, player) = await Setup(hp: 10);
        using var _ = bundle;
        var first = Give(bundle, player, Potion, 1);
        var apple = Give(bundle, player, Apple, 1);
        var secondStack = new ItemInstance { Id = 99, TemplateId = Potion, Count = 1 }; // a second potion stack
        player.Inventory.Items.Add(secondStack);
        var (rejected, _, _) = Watch(bundle);

        Assert.True(bundle.ItemUse.TryUse(player, first.Id));
        Assert.False(bundle.ItemUse.TryUse(player, secondStack.Id)); // same group "potion"
        Assert.Equal(ItemUseController.ReasonCooldown, Assert.Single(rejected).Reason);
        Assert.True(bundle.ItemUse.TryUse(player, apple.Id));        // group "food" is independent
        Assert.Equal(1, secondStack.Count);
    }

    [Fact]
    public async Task TheCooldownIsPerPlayer_AndSessionOnly()
    {
        var (bundle, player) = await Setup(hp: 10);
        using var _ = bundle;
        await bundle.Characters.AttachOrCreateAsync(2);
        var other = bundle.Entities.GetPlayer(2);
        other.Health.Hp = 10;
        var mine = Give(bundle, player, Potion, 2);
        var theirs = Give(bundle, other, Potion, 1);

        Assert.True(bundle.ItemUse.TryUse(player, mine.Id));
        Assert.True(bundle.ItemUse.TryUse(other, theirs.Id)); // my cooldown does not block them
        Assert.Contains("potion", player.ItemCooldownEndTick.Keys);
    }

    // ---- does not interrupt ----------------------------------------------------------------------------------------

    [Fact]
    public async Task UsingAnItem_DoesNotInterruptARunningAttack()
    {
        var (bundle, player) = await Setup(hp: 40);
        using var _ = bundle;
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        Assert.True(bundle.SkillCtl.HasActiveCast(player));
        var stack = Give(bundle, player, Potion, 1);
        var interrupts = new List<object>();
        bundle.Events.Subscribe<CastInterrupted>(interrupts.Add);
        bundle.Events.Subscribe<AttackEnded>(interrupts.Add);

        Assert.True(bundle.ItemUse.TryUse(player, stack.Id));

        Assert.True(bundle.SkillCtl.HasActiveCast(player));
        Assert.Empty(interrupts);
    }

    // ---- persistence ------------------------------------------------------------------------------------------------

    [Fact]
    public async Task TheChangedBag_IsPersisted_AndSurvivesAReload()
    {
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        var provider = services.BuildServiceProvider();
        int characterId;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var character = new Character { AccountId = 1, Name = "Quaffer", Level = 1, X = 400, Y = 300, Z = 0 };
            db.Characters.Add(character);
            await db.SaveChangesAsync();
            characterId = character.Id;
        }

        using (var bundle = TestServices.Build(provider: provider))
        {
            await bundle.Characters.AttachOrCreateAsync(characterId);
            var player = bundle.Entities.GetPlayer(characterId);
            player.Health.Hp = 10;
            var stack = Give(bundle, player, Potion, 3);
            Assert.True(bundle.ItemUse.TryUse(player, stack.Id));

            // The write is fire-and-forget and may race the earlier "3 potions" write: poll until the final state is there.
            var persisted = await WaitFor(() =>
            {
                using var scope = provider.CreateScope();
                var rows = scope.ServiceProvider.GetRequiredService<GameDbContext>().CharacterItems.AsNoTracking().Where(i => i.CharacterId == characterId).ToList();
                return rows.Count == 1 && rows[0].Count == 2;
            });
            Assert.True(persisted);
        }

        using var reconnected = TestServices.Build(provider: provider);
        await reconnected.Characters.AttachOrCreateAsync(characterId);
        Assert.Equal(2, CountOf(reconnected.Entities.GetPlayer(characterId), Potion));
    }

    private static async Task<bool> WaitFor(Func<bool> condition, int timeoutMs = 3000)
    {
        for (var waited = 0; waited < timeoutMs; waited += 20)
        {
            if (condition()) return true;
            await Task.Delay(20);
        }
        return condition();
    }

    // ---- level-up heal ----------------------------------------------------------------------------------------------

    [Fact]
    public async Task ALevelUp_PublishesActorHealed_WithTheNewMaxHp()
    {
        var (bundle, player) = await Setup(hp: 30);
        using var _ = bundle;
        var healed = new List<ActorHealed>();
        bundle.Events.Subscribe<ActorHealed>(healed.Add);

        bundle.Levels.GrantExp(player, 100); // 1 -> 2: +10 max HP, full heal

        var h = Assert.Single(healed);
        Assert.Equal((110, 110, 80), (h.Hp, h.MaxHp, h.Amount));
        Assert.Equal(110, player.Health.Hp);
    }

    // ---- wire -------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task PacketShapes_ItemUsed_ItemUseRejected_ActorHealed_AndInventoryUse()
    {
        var (bundle, player) = await Setup();
        using var _ = bundle;
        var potion = Give(bundle, player, Potion, 2);
        var brick = Give(bundle, player, PlainStackable, 1);
        var potionName = HearthData.Item("Health Potion").Name;

        Assert.Equal(
            "{\"type\":\"ItemUsed\",\"payload\":{\"objectId\":" + potion.Id + ",\"templateId\":" + Potion + ",\"name\":\"" + potionName + "\",\"cooldownMs\":15000,\"cooldownGroup\":\"potion\",\"healed\":50}}",
            Wire(PacketFactory.BuildItemUsedPacket(new ItemUsed(player, potion.Id, GameData.GetItem(Potion), 15000, "potion", 50))));
        Assert.Equal(
            "{\"type\":\"ItemUseRejected\",\"payload\":{\"objectId\":7,\"reason\":\"cooldown\"}}",
            Wire(PacketFactory.BuildItemUseRejectedPacket(new ItemUseRejected(player, 7, ItemUseController.ReasonCooldown))));
        Assert.Equal(
            "{\"type\":\"ActorHealed\",\"payload\":{\"objectId\":1,\"amount\":50,\"hp\":90,\"maxHp\":100}}",
            Wire(PacketFactory.BuildActorHealedPacket(new ActorHealed(player, 50, 90, 100))));

        using var inv = JsonDocument.Parse(Wire(PacketFactory.BuildInventoryPacket(player)));
        var items = inv.RootElement.GetProperty("payload").GetProperty("items").EnumerateArray().ToList();
        var potionUse = items.Single(i => i.GetProperty("objectId").GetInt32() == potion.Id).GetProperty("use");
        Assert.Equal("{\"healHp\":50,\"healPct\":0,\"cooldownMs\":15000,\"cooldownGroup\":\"potion\"}", potionUse.GetRawText());
        Assert.Equal(JsonValueKind.Null, items.Single(i => i.GetProperty("objectId").GetInt32() == brick.Id).GetProperty("use").ValueKind);
        // Item icon key (ItemTemplate.Icon): every inventory entry carries the id the client loads /icons/<id>.png by.
        Assert.Equal("1_health_potion", items.Single(i => i.GetProperty("objectId").GetInt32() == potion.Id).GetProperty("icon").GetString());
        Assert.Equal(HearthData.Items.First(t => t.TemplateId == PlainStackable).Icon, items.Single(i => i.GetProperty("objectId").GetInt32() == brick.Id).GetProperty("icon").GetString());
    }

    [Fact]
    public async Task Routing_TheOwnerHearsItemUsedAndRejections_NearbyPlayersOnlyHearActorHealed()
    {
        var (bundle, player) = await Setup(hp: 40);
        using var _ = bundle;
        await bundle.Characters.AttachOrCreateAsync(2);
        var stack = Give(bundle, player, Potion, 2);

        var ownerSocket = new RecordingWebSocket();
        var watcherSocket = new RecordingWebSocket();
        var ownerCi = new ConnectionInfo { Socket = ownerSocket, AccountId = 1, SessionId = "owner" };
        var watcherCi = new ConnectionInfo { Socket = watcherSocket, AccountId = 2, SessionId = "watcher" };
        bundle.Connections.Register(ownerCi);
        bundle.Connections.Register(watcherCi);
        bundle.Connections.SetActiveCharacter(ownerCi, 1);
        bundle.Connections.SetActiveCharacter(watcherCi, 2);
        var broadcaster = new GameEventBroadcaster(bundle.Events, bundle.Connections, bundle.Grid); // subscribes in its constructor
        GC.KeepAlive(broadcaster);

        Assert.True(bundle.ItemUse.TryUse(player, stack.Id));
        Assert.False(bundle.ItemUse.TryUse(player, stack.Id)); // cooldown
        await WaitFor(() => ownerSocket.Sent.Count >= 4 && watcherSocket.Sent.Count >= 1);

        Assert.Equal(new[] { "ItemUsed", "ActorHealed", "Inventory", "ItemUseRejected" }, Types(ownerSocket));
        Assert.Equal(new[] { "ActorHealed" }, Types(watcherSocket));
    }

    private static List<string> Types(RecordingWebSocket socket)
    {
        lock (socket.Sent) return socket.Sent.Select(s => JsonDocument.Parse(s).RootElement.GetProperty("type").GetString()).ToList();
    }
}
