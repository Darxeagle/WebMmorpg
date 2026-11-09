using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="QuestController"/>'s mechanics against the real shipped (Hearthfield) quest chains, located by SHAPE
/// through <see cref="HearthData"/> (a root Kill quest with a same-giver sequel, a Collect quest, a Talk quest) instead of
/// hard-coded quest/NPC ids, so a content rebuild that renumbers things does not break the mechanism tests; a missing shape
/// fails loudly naming what is gone. A real <see cref="PlayerActor"/> is spawned via
/// <see cref="CharacterService.AttachOrCreateAsync"/> (lands at <see cref="PlayerController.DefaultSpawnPos"/>), and NPCs are
/// placed right on top of it so every interaction is trivially in-range - this file isn't testing
/// <see cref="QuestController.InteractRange"/> itself.
/// </summary>
[Collection("GameData overlay tests")]
public class QuestTests
{
    // The Kill chain: a root Kill quest (no prerequisite) and the same giver's direct sequel.
    private static readonly QuestTemplate KillRoot = HearthData.KillChainRoot();
    private static readonly QuestTemplate KillSequel = HearthData.SequelOf(KillRoot);
    // A Collect quest (hold N of an item), gated behind a prerequisite we mark completed by hand.
    private static readonly QuestTemplate CollectQuest = HearthData.Quest(q => q.ObjectiveKind == QuestObjectiveKind.Collect && q.RewardItemTemplateId != 0, "Collect quest with an item reward");
    // A Talk quest (talk to a target NPC), also gated behind a prerequisite we mark completed by hand.
    private static readonly QuestTemplate TalkQuest = HearthData.Quest(q => q.ObjectiveKind == QuestObjectiveKind.Talk, "Talk quest");

    private static int GiverId => KillRoot.GiverNpcTemplateId;
    private static int KillTargetId => KillRoot.ObjectiveTemplateId;
    private static int KillSequelTargetId => KillSequel.ObjectiveTemplateId;
    private static int UnrelatedNpcId => HearthData.NpcWithoutQuests(slot: 0, NpcKind.Merchant).TemplateId; // an NPC that gives no shipped quest (its own slot: overlay quests are process-wide across parallel classes)

    /// <summary>Lets <paramref name="player"/> accept <paramref name="quest"/>: marks its prerequisites completed and raises the level to its MinLevel.</summary>
    private static void Unlock(PlayerActor player, QuestTemplate quest)
    {
        if (quest.RequiresQuestId != 0) player.Quests[quest.RequiresQuestId] = new QuestProgress { State = QuestState.Completed };
        foreach (var extra in quest.ExtraRequiresQuestIds ?? System.Array.Empty<int>()) player.Quests[extra] = new QuestProgress { State = QuestState.Completed };
        player.Level = System.Math.Max(player.Level, quest.MinLevel);
    }

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildWithPlayer()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        Unlock(player, KillRoot); // the shipped chain sits behind prerequisites and a MinLevel: these tests are about the kill chain, not the gates
        return (bundle, player);
    }

    private static void Kill(TestServiceBundle bundle, NpcActor target, IActor attacker) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker, target.Health.MaxHp, onDamaged: target.Behavior.NotifyDamaged);

    [Fact]
    public async Task TryAcceptQuest_SucceedsForARootQuest_ButNotForItsUnstartedSequel()
    {
        var (bundle, player) = await BuildWithPlayer();
        HearthData.CompletePrerequisites(player, KillSequel, except: KillRoot.Id); player.Level = System.Math.Max(player.Level, KillSequel.MinLevel); // isolate the prerequisite gate from the level gate
        var giver = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos);

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, KillRoot.Id)); // no prerequisite
        Assert.True(player.Quests.ContainsKey(KillRoot.Id));

        Assert.False(bundle.Quests.TryAcceptQuest(player, giver, KillSequel.Id)); // requires the root completed, not just accepted
        Assert.False(player.Quests.ContainsKey(KillSequel.Id));

        Assert.False(bundle.Quests.TryAcceptQuest(player, giver, KillRoot.Id)); // already active - cannot accept twice
    }

    /// <summary>
    /// The one deliberate exception to this file's "place NPCs right on top of the player" convention —
    /// OpenDialogue now auto-approaches an out-of-range giver instead of silently no-oping (see
    /// <see cref="QuestController.OpenDialogue"/>/<see cref="InteractMovementController"/>, the same
    /// mechanism <see cref="GatherTests.TryStartGather_OutOfRange_ApproachesFirst_ThenChannelsAndGathers"/>
    /// proves for resource nodes), so this one places the quest giver far away on purpose to prove it.
    /// </summary>
    [Fact]
    public async Task TalkToNpc_OutOfRange_ApproachesFirst_ThenOpensTheDialoguePanel()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos with { X = PlayerController.DefaultSpawnPos.X + 300 });

        NpcDialogueOpened opened = null;
        bundle.Events.Subscribe<NpcDialogueOpened>(e => opened = e);

        await bundle.QuestSvc.TalkToNpcAsync(1, hunter.Id);
        Assert.True(player.Movement.IsMoving); // approach kicked off, not an immediate no-op
        Assert.Null(opened);

        bundle.Loop.AdvanceTicks(150); // plenty of time to close the ~300-unit distance

        Assert.NotNull(opened);
        Assert.Equal(hunter.Id, opened.Npc.Id);
    }

    [Fact]
    public async Task KillObjective_TracksProgressFromCreditedKills_AndTurnInGrantsGoldAndItemReward()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id));
        var need = KillRoot.ObjectiveCount;

        for (var i = 0; i < need - 1; i++)
            Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KillTargetId), PlayerController.DefaultSpawnPos), player);
        Assert.Equal(need - 1, player.Quests[KillRoot.Id].Progress);
        Assert.False(QuestController.IsObjectiveComplete(player, KillRoot, player.Quests[KillRoot.Id]));
        Assert.False(bundle.Quests.TryTurnIn(player, hunter, KillRoot.Id)); // objective not met yet

        Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KillTargetId), PlayerController.DefaultSpawnPos), player);
        Assert.Equal(need, player.Quests[KillRoot.Id].Progress);

        // The kills' own loot may have landed in the bag already (LootController.SpawnDrop's kill-time hand-off), so the reward's
        // contribution is measured as a delta on top of whatever the bag held just before the turn-in.
        var rewardsBefore = player.Inventory.Items.Where(i => i.TemplateId == KillRoot.RewardItemTemplateId).Sum(i => i.Count);

        var goldBefore = player.Gold;
        Assert.True(bundle.Quests.TryTurnIn(player, hunter, KillRoot.Id));
        Assert.Equal(QuestState.Completed, player.Quests[KillRoot.Id].State);
        Assert.Equal(goldBefore + KillRoot.RewardGold, player.Gold);
        var rewardsAfter = player.Inventory.Items.Where(i => i.TemplateId == KillRoot.RewardItemTemplateId).Sum(i => i.Count);
        Assert.Equal(KillRoot.RewardItemCount, rewardsAfter - rewardsBefore);
    }

    /// <summary>A quest with no separate finisher (TurnInNpcTemplateId 0: the shape <see cref="HearthData.KillChainRoot"/> picks): the giver is still the hand-in NPC, and a successful accept / turn-in closes the dialogue window instead of republishing the dialogue.</summary>
    [Fact]
    public async Task ShippedKillChain_GiverIsTheFinisher_AndAcceptAndTurnInEachCloseTheDialogue()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos);
        Assert.Equal(0, KillRoot.TurnInNpcTemplateId);
        Assert.Equal(GiverId, QuestController.TurnInNpcId(KillRoot));
        var closed = new System.Collections.Generic.List<NpcDialogueClosed>();
        var opened = 0;
        bundle.Events.Subscribe<NpcDialogueClosed>(e => closed.Add(e));
        bundle.Events.Subscribe<NpcDialogueOpened>(e => opened++);

        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id));
        Assert.Single(closed);
        Assert.Equal(hunter.Id, closed[0].Npc.Id);

        Assert.False(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id)); // already accepted: nothing new is sent
        Assert.Single(closed);

        for (var i = 0; i < KillRoot.ObjectiveCount; i++)
            Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KillTargetId), PlayerController.DefaultSpawnPos), player);
        Assert.True(bundle.Quests.TryTurnIn(player, hunter, KillRoot.Id));

        Assert.Equal(2, closed.Count);
        Assert.Equal(hunter.Id, closed[1].Npc.Id);
        Assert.Equal(0, opened);
    }

    [Fact]
    public async Task KillObjective_OnlyCreditsTheActualKiller_NotAnUnrelatedPlayersQuest()
    {
        var (bundle, player) = await BuildWithPlayer();
        await bundle.Characters.AttachOrCreateAsync(2);
        var bystander = bundle.Entities.GetPlayer(2);
        Unlock(bystander, KillRoot);

        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos);
        bundle.Quests.TryAcceptQuest(bystander, hunter, KillRoot.Id);

        var target = bundle.Npcs.Spawn(GameData.GetNpc(KillTargetId), PlayerController.DefaultSpawnPos);
        Kill(bundle, target, player); // player (no active quest) gets the kill, not bystander

        Assert.Equal(0, bystander.Quests[KillRoot.Id].Progress);
    }

    [Fact]
    public async Task CollectObjective_ProgressComesLiveFromInventory_AndTurnInConsumesTheItems()
    {
        var (bundle, player) = await BuildWithPlayer();
        Unlock(player, CollectQuest);
        var giver = bundle.Npcs.Spawn(GameData.GetNpc(CollectQuest.GiverNpcTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, CollectQuest.Id));
        var finisher = bundle.Npcs.Spawn(GameData.GetNpc(QuestController.TurnInNpcId(CollectQuest)), PlayerController.DefaultSpawnPos); // shipped Collect quest may be handed in at someone other than its giver
        var item = CollectQuest.ObjectiveTemplateId;
        var need = CollectQuest.ObjectiveCount;

        await bundle.Inventory.GiveItemAsync(1, item, need - 2);
        Assert.Equal(need - 2, QuestController.ProgressValue(player, CollectQuest, player.Quests[CollectQuest.Id]));
        Assert.False(bundle.Quests.TryTurnIn(player, finisher, CollectQuest.Id));

        await bundle.Inventory.GiveItemAsync(1, item, 2); // now holding exactly the required amount
        Assert.Equal(need, QuestController.ProgressValue(player, CollectQuest, player.Quests[CollectQuest.Id]));

        Assert.True(bundle.Quests.TryTurnIn(player, finisher, CollectQuest.Id));
        Assert.Equal(0, player.Inventory.Items.Where(i => i.TemplateId == item).Sum(i => i.Count)); // consumed
        Assert.Equal(CollectQuest.RewardItemCount, player.Inventory.Items.Where(i => i.TemplateId == CollectQuest.RewardItemTemplateId).Sum(i => i.Count)); // reward item
    }

    /// <summary>A Collect objective counts only spare (unequipped) copies, like <see cref="MerchantController.TrySell"/> and crafting: <see cref="InventoryController.CountUnequipped"/> (fixed together with the TryConsume extraction; was a known bug).</summary>
    [Fact]
    public async Task CollectObjective_ShouldNotCountAnEquippedCopy_OnlySpareUnequippedOnes()
    {
        var ShortSwordTemplateId = HearthData.Item("Short Sword").TemplateId; // items.json: Stackable=false, EquipSlot=Weapon
        var (bundle, player) = await BuildWithPlayer();

        await bundle.Inventory.GiveItemAsync(1, ShortSwordTemplateId, 1);
        var sword = player.Inventory.Items.Single(i => i.TemplateId == ShortSwordTemplateId);
        await bundle.Inventory.EquipItemAsync(1, sword.Id);
        Assert.Equal(EquipSlot.Weapon, sword.Slot); // confirmed equipped, not a spare bag copy

        var quest = new QuestTemplate(Id: 9040, Name: "n", Description: "d", GiverNpcTemplateId: 1, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Collect, ObjectiveTemplateId: ShortSwordTemplateId, ObjectiveCount: 1, RewardGold: 0);
        var progress = new QuestProgress { State = QuestState.Active };

        Assert.Equal(0, QuestController.ProgressValue(player, quest, progress)); // the player has no spare copy to give up
    }

    [Fact]
    public async Task QuestChain_SecondQuestOnlyAcceptableAfterFirstIsTurnedIn()
    {
        var (bundle, player) = await BuildWithPlayer();
        HearthData.CompletePrerequisites(player, KillSequel, except: KillRoot.Id); player.Level = System.Math.Max(player.Level, KillSequel.MinLevel); // isolate the chain gate from the level gate
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos);

        bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id);
        for (var i = 0; i < KillRoot.ObjectiveCount; i++)
            Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KillTargetId), PlayerController.DefaultSpawnPos), player);
        bundle.Quests.TryTurnIn(player, hunter, KillRoot.Id);

        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillSequel.Id)); // now unlocked
        for (var i = 0; i < KillSequel.ObjectiveCount; i++)
            Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KillSequelTargetId), PlayerController.DefaultSpawnPos), player);
        Assert.True(bundle.Quests.TryTurnIn(player, hunter, KillSequel.Id));

        Assert.Equal(QuestState.Completed, player.Quests[KillRoot.Id].State);
        Assert.Equal(QuestState.Completed, player.Quests[KillSequel.Id].State);
    }

    [Fact]
    public async Task TryAcceptQuest_FailsWhenTheGiverIsAnUnrelatedNpc()
    {
        var (bundle, player) = await BuildWithPlayer();
        var bystander = bundle.Npcs.Spawn(GameData.GetNpc(UnrelatedNpcId), PlayerController.DefaultSpawnPos);

        Assert.False(bundle.Quests.TryAcceptQuest(player, bystander, KillRoot.Id)); // the root quest's giver is someone else
        Assert.False(player.Quests.ContainsKey(KillRoot.Id));
    }

    /// <summary>A finale requiring two independent branches (e.g. an investigation side-quest plus its main chain) via <see cref="QuestTemplate.ExtraRequiresQuestIds"/> — both the primary <see cref="QuestTemplate.RequiresQuestId"/> and every extra must be completed, not just one.</summary>
    [Fact]
    public void PrereqMet_RequiresThePrimaryAndEveryExtraPrerequisite()
    {
        var quest = new QuestTemplate(
            Id: 9010, Name: "Finale", Description: "d", GiverNpcTemplateId: 1, RequiresQuestId: 9001,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: 1, ObjectiveCount: 1, RewardGold: 0,
            ExtraRequiresQuestIds: new[] { 9002, 9003 });
        var player = new PlayerActor();

        Assert.False(QuestController.PrereqMet(player, quest)); // nothing completed yet

        player.Quests[9001] = new QuestProgress { State = QuestState.Completed };
        Assert.False(QuestController.PrereqMet(player, quest)); // primary met, both extras still missing

        player.Quests[9002] = new QuestProgress { State = QuestState.Completed };
        Assert.False(QuestController.PrereqMet(player, quest)); // one extra still missing

        player.Quests[9003] = new QuestProgress { State = QuestState.Completed };
        Assert.True(QuestController.PrereqMet(player, quest)); // all three now completed
    }

    [Fact]
    public async Task TryCancelQuest_RemovesAnActiveQuest_AndItCanBeAcceptedAgainAfterward()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos);
        bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id);

        var target = bundle.Npcs.Spawn(GameData.GetNpc(KillTargetId), PlayerController.DefaultSpawnPos);
        Kill(bundle, target, player); // some progress, to prove it's discarded rather than just hidden

        Assert.True(bundle.Quests.TryCancelQuest(player, KillRoot.Id));
        Assert.False(player.Quests.ContainsKey(KillRoot.Id));

        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id)); // re-offerable, starts fresh
        Assert.Equal(0, player.Quests[KillRoot.Id].Progress);
    }

    [Fact]
    public async Task TryCancelQuest_FailsWhenNotActive()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos);

        Assert.False(bundle.Quests.TryCancelQuest(player, KillRoot.Id)); // never accepted

        bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id);
        for (var i = 0; i < KillRoot.ObjectiveCount; i++)
            Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KillTargetId), PlayerController.DefaultSpawnPos), player);
        bundle.Quests.TryTurnIn(player, hunter, KillRoot.Id);

        Assert.False(bundle.Quests.TryCancelQuest(player, KillRoot.Id)); // already completed
        Assert.Equal(QuestState.Completed, player.Quests[KillRoot.Id].State);
    }

    [Fact]
    public async Task TryAcceptQuest_FailsWhenOutOfRange()
    {
        var (bundle, player) = await BuildWithPlayer();
        var farAway = new Position(PlayerController.DefaultSpawnPos.X + 5000, PlayerController.DefaultSpawnPos.Y, 0);
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), farAway);

        Assert.False(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id));
        Assert.False(player.Quests.ContainsKey(KillRoot.Id));
    }

    /// <summary>
    /// The generic mechanism every per-location "TalkQuest_Credits..." test (SunkenTankardTests,
    /// CogwrackFoundryTests, WitheredCarnivalTests, etc.) re-derives against its own giver/target pair —
    /// proven once, here, so those location suites only need to check that THEIR OWN quest is wired to the
    /// right giver/target and carries the right dialogue text, not re-prove that talking-once is what
    /// credits a <see cref="QuestObjectiveKind.Talk"/> objective.
    /// </summary>
    [Fact]
    public async Task TalkObjective_CreditsOnlyOnFirstDialogueWithTheTarget_RetalkingDoesNotOverCount()
    {
        var (bundle, player) = await BuildWithPlayer();
        Unlock(player, TalkQuest);
        var giver = bundle.Npcs.Spawn(GameData.GetNpc(TalkQuest.GiverNpcTemplateId), PlayerController.DefaultSpawnPos);
        var witness = bundle.Npcs.Spawn(GameData.GetNpc(TalkQuest.ObjectiveTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, TalkQuest.Id));

        Assert.False(QuestController.IsObjectiveComplete(player, TalkQuest, player.Quests[TalkQuest.Id]));

        bundle.Quests.OpenDialogue(player, witness); // talking IS the objective for a Talk quest
        Assert.Equal(1, QuestController.ProgressValue(player, TalkQuest, player.Quests[TalkQuest.Id]));
        Assert.True(QuestController.IsObjectiveComplete(player, TalkQuest, player.Quests[TalkQuest.Id]));

        bundle.Quests.OpenDialogue(player, witness); // re-talking to the same NPC instance must not over-count
        Assert.Equal(1, QuestController.ProgressValue(player, TalkQuest, player.Quests[TalkQuest.Id]));
    }

    /// <summary>
    /// The generic mechanism every per-location "...HaveAnInProgressVoiceDistinctFromTheirOfferPitch" Theory
    /// re-derives per quest id — proven once, here, on synthetic templates so those location suites only
    /// need to check which of their own quests authored a distinct line, not re-prove the fallback itself.
    /// </summary>
    [Fact]
    public void ActiveDialogueText_FallsBackToDescription_WhenNoInProgressOverrideIsAuthored()
    {
        var quest = new QuestTemplate(Id: 9020, Name: "n", Description: "offer pitch", GiverNpcTemplateId: 1, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: 1, ObjectiveCount: 1, RewardGold: 0);
        Assert.Null(quest.InProgressDescription);
        Assert.Equal("offer pitch", QuestController.ActiveDialogueText(quest));
    }

    [Fact]
    public void ActiveDialogueText_UsesInProgressDescription_WhenAuthored()
    {
        var quest = new QuestTemplate(Id: 9021, Name: "n", Description: "offer pitch", GiverNpcTemplateId: 1, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: 1, ObjectiveCount: 1, RewardGold: 0,
            InProgressDescription: "still waiting on you");
        Assert.Equal("still waiting on you", QuestController.ActiveDialogueText(quest));
    }

    /// <summary>Text/ImageLink follow the same "additive trailing optional param" convention as InProgressDescription/RewardExp/MinLevel before them — null by default, settable via `with` without disturbing any other field.</summary>
    [Fact]
    public void QuestTemplate_TextAndImageLink_DefaultToNull_AndRoundTripWhenSet()
    {
        var quest = new QuestTemplate(Id: 9030, Name: "n", Description: "offer pitch", GiverNpcTemplateId: 1, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: 1, ObjectiveCount: 1, RewardGold: 0);
        Assert.Null(quest.Text);
        Assert.Null(quest.ImageLink);

        var withOffer = quest with { Text = "A full spoken-offer paragraph.", ImageLink = "/art-cache/abc123.png" };
        Assert.Equal("A full spoken-offer paragraph.", withOffer.Text);
        Assert.Equal("/art-cache/abc123.png", withOffer.ImageLink);
        Assert.Equal("offer pitch", withOffer.Description); // Description itself is untouched — Text is additive, not a replacement
    }

    /// <summary>
    /// Locks in the deliberate offer-only scope: <see cref="QuestTemplate.Text"/>/<see cref="QuestTemplate.ImageLink"/>
    /// ride along on a <see cref="PacketFactory.BuildDialoguePacket"/> <c>offerable</c> entry (not-yet-accepted
    /// quest) but never on an <c>active</c> one (already accepted), even for the exact same quest template —
    /// there is no in-progress/turn-in variant of this content and none is planned.
    /// </summary>
    [Fact]
    public async Task BuildDialoguePacket_OfferableCarriesTextAndImageLink_ActiveNeverDoes()
    {
        var (bundle, player) = await BuildWithPlayer();
        var offerQuest = new QuestTemplate(Id: 9040, Name: "Offer Quest", Description: "d", GiverNpcTemplateId: UnrelatedNpcId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KillTargetId, ObjectiveCount: 1, RewardGold: 0,
            Text: "A spoken offer paragraph.", ImageLink: "/art-cache/offer.png");
        var activeQuest = new QuestTemplate(Id: 9041, Name: "Active Quest", Description: "d2", GiverNpcTemplateId: UnrelatedNpcId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KillTargetId, ObjectiveCount: 1, RewardGold: 0,
            Text: "Should never surface once active.", ImageLink: "/art-cache/active.png");
        using var overlay = new QuestDataOverlay(offerQuest, activeQuest);
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(UnrelatedNpcId), PlayerController.DefaultSpawnPos); // a giver whose ONLY quests are the two synthetic ones
        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, questId: 9041)); // moves activeQuest into the active bucket

        var packet = PacketFactory.BuildDialoguePacket(hunter, player);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(packet));
        var payload = doc.RootElement.GetProperty("payload");

        var offerable = payload.GetProperty("offerable").EnumerateArray().Single(q => q.GetProperty("questId").GetInt32() == 9040);
        Assert.Equal("A spoken offer paragraph.", offerable.GetProperty("text").GetString());
        Assert.Equal("/art-cache/offer.png", offerable.GetProperty("imageLink").GetString());

        var active = payload.GetProperty("active").EnumerateArray().Single(q => q.GetProperty("questId").GetInt32() == 9041);
        Assert.False(active.TryGetProperty("text", out _));
        Assert.False(active.TryGetProperty("imageLink", out _));
    }

    /// <summary>
    /// BUG repro: <see cref="QuestController.TryAcceptQuest"/>/<see cref="QuestController.TryTurnIn"/> only
    /// ever check <see cref="CombatController.InRange"/> (raw Euclidean distance between two <see cref="Position"/>
    /// values, no <see cref="ActorBase.MapId"/> component at all) — neither them nor their <see cref="QuestService"/>
    /// callers (<see cref="QuestService.AcceptQuestAsync"/>, the real network entry point for a client's
    /// "AcceptQuest" message) ever compare the player's own <see cref="ActorBase.MapId"/> against the giver
    /// NPC's. Same class of gap as the already-filed <see cref="GatherService"/>/<see cref="InteractableService"/>
    /// entry in BUGS.md (itself modeled on the sibling cross-map entries) — that entry's own
    /// "worth the same five-minute check" follow-up named this exact method as unconfirmed. See BUGS.md.
    /// </summary>
    [Fact(Skip = "BUG: QuestService/QuestController never check player.MapId against the giver NPC's MapId — see BUGS.md")]
    public async Task TryAcceptQuest_GiverIsOnACompletelyDifferentMapThanThePlayer_ShouldBeRejected()
    {
        var (bundle, player) = await BuildWithPlayer(); // spawns on the default map at PlayerController.DefaultSpawnPos

        // The only quest giver anywhere in this test lives on a totally different, unrelated map, at the exact
        // same raw coordinates the player themselves spawned at on their own map.
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(GiverId), PlayerController.DefaultSpawnPos, mapId: "test_quest_other_map");

        // Expected: a giver NPC on a map the player isn't on shouldn't be reachable at all, regardless of raw
        // coordinate coincidence. Actual: nothing anywhere ever compares the two MapIds, so InRange alone
        // (distance 0 here) is enough for this to succeed exactly as if the Hunter were genuinely local.
        await bundle.QuestSvc.AcceptQuestAsync(1, hunter.Id, questId: KillRoot.Id);
        Assert.False(player.Quests.ContainsKey(KillRoot.Id));
    }
}
