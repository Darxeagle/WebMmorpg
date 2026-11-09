using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>Which quest-indicator icon (WoW-style "!"/"?") a viewer should see above an NPC — see <see cref="QuestController.GetIndicatorFor"/>. Precedence (highest wins): <see cref="GoldQuestion"/> &gt; <see cref="GoldExclamation"/> &gt; <see cref="GrayQuestion"/> &gt; <see cref="GrayExclamation"/> &gt; <see cref="None"/>.</summary>
public enum QuestIndicator { None, GoldExclamation, GrayExclamation, GoldQuestion, GrayQuestion }

/// <summary>
/// Gameplay-owned policy for quests — the same role <see cref="MerchantController"/> plays for shop
/// transactions: pure mutation of <see cref="PlayerActor.Quests"/> plus publishing the domain events that
/// report it, no DB or network access. A quest is a single objective (<see cref="QuestObjectiveKind"/> —
/// kill N of an NpcTemplate, hold N of an ItemTemplate, talk to N NpcTemplate instances, or gather N of a
/// ResourceNodeTemplate) plus a reward, optionally chained onto one or more prerequisites via
/// <see cref="QuestTemplate.RequiresQuestId"/>/<see cref="QuestTemplate.ExtraRequiresQuestIds"/>.
/// Kill/Talk/Gather-objective progress is each tracked here via a subscription to the domain event that
/// reports it (<see cref="ActorDamaged"/>, <see cref="OpenDialogue"/>, <see cref="GatherCompleted"/>
/// respectively) — independent of whatever else also reacts to that same event for unrelated reasons (e.g.
/// <see cref="NpcController"/> also subscribes to <see cref="ActorDamaged"/>). A Collect-objective quest
/// has no persisted counter at all: its progress is derived live from the player's current inventory (see
/// <see cref="ProgressValue"/>), so it's always correct even if items are sold/dropped/re-gathered in
/// between, and turn-in simply consumes them on the spot. A <see cref="QuestObjectiveKind.None"/> quest has
/// no objective: it is ready to turn in the moment it is accepted, and no credit path ever touches it.
/// The counter kinds (Kill, Gather, Track, UseSkill, Sell, Buy, Craft, EnterZone) all share one persisted
/// <see cref="QuestProgress.Progress"/> counter credited through <see cref="CreditCounter"/>; UseSkill ignores
/// auto-attacks (<see cref="CastShape.AutoAttack"/>), and an ObjectiveTemplateId of 0 means "any" for
/// Equip/UseSkill/Sell/Buy/Craft. An <see cref="QuestObjectiveKind.Equip"/> quest is live like Collect: its progress is the
/// number of currently EQUIPPED matching items, so it is already satisfied when the item is worn at accept time.
/// A <see cref="QuestTemplate.IsRepeatable"/> quest (the bounty board) can be taken again on a later UTC
/// <see cref="DayIndex"/>: its Completed entry stays in <see cref="PlayerActor.Quests"/> (with <see cref="QuestProgress.CompletedDay"/> /
/// <see cref="QuestProgress.TimesCompleted"/>) until it is re-accepted, and <see cref="IsOfferable"/> is the one place that decides when it is offered again.
/// An AUTO quest (<see cref="QuestTemplate.AutoOffer"/>, no giver) is offered by the game itself, not by an NPC: <see cref="IsAutoOffered"/> is its offer rule, <see cref="RefreshAutoOffers"/> announces a change of the set,
/// <see cref="TryAcceptAutoQuest"/> accepts it with no NPC, and from then on it is an ordinary quest (handed in at <see cref="TurnInNpcId"/>).
/// </summary>
public class QuestController
{
    /// <summary>How close a player needs to be to talk to/accept from/turn in to an NPC — same value as <see cref="MerchantController.InteractRange"/>.</summary>
    public const double InteractRange = 80.0;

    private readonly GameEventBus _events;
    private readonly InventoryController _inventory;
    private readonly InteractMovementController _interact;
    private readonly LevelController _levels;
    private readonly SpatialGridController _grid;
    private readonly SkillBookController _skillBook;

    public QuestController(GameEventBus events, InventoryController inventory, InteractMovementController interact, LevelController levels, SpatialGridController grid, SkillBookController skillBook)
    {
        _events = events;
        _inventory = inventory;
        _interact = interact;
        _levels = levels;
        _grid = grid;
        _skillBook = skillBook;

        events.Subscribe<ActorDamaged>(OnActorDamaged);
        events.Subscribe<GatherCompleted>(OnGatherCompleted);
        events.Subscribe<TriggerEntered>(OnTriggerEntered);
        events.Subscribe<PlayerLeveledUp>(e => RefreshNearbyIndicatorsFor(e.Owner));
        events.Subscribe<PlayerQuestsChanged>(e => RefreshNearbyIndicatorsFor(e.Owner));
        // The auto-quest offer depends on kills, level and the quest list. Every kill ends in PlayerExpChanged (NpcController counts the kill first, and even a kill that pays no XP publishes it)
        // and so does a level-up (published after the level moved), so this one subscription is the "on a kill" and "on a level-up" check.
        events.Subscribe<PlayerExpChanged>(e => RefreshAutoOffers(e.Owner));
        events.Subscribe<PlayerQuestsChanged>(e => RefreshAutoOffers(e.Owner));
        // A Collect quest has no counter: its '?' flips gold the moment the inventory holds enough, so an inventory
        // change re-evaluates the indicators too (only worth the sweep when the owner has an Active Collect quest).
        events.Subscribe<ItemAdded>(e => { if (HasActiveLiveQuest(e.Owner, QuestObjectiveKind.Collect, e.Item.TemplateId)) RefreshNearbyIndicatorsFor(e.Owner); });
        events.Subscribe<ItemRemoved>(e => { if (HasActiveLiveQuest(e.Owner, QuestObjectiveKind.Collect, e.TemplateId)) RefreshNearbyIndicatorsFor(e.Owner); });
        // Wearing/taking off an item changes BOTH live kinds (see OnEquipmentChanged), refreshed through the one PlayerQuestsChanged path.
        events.Subscribe<ItemEquipped>(e => OnEquipmentChanged(e.Owner, e.Item.TemplateId));
        events.Subscribe<ItemUnequipped>(e => OnEquipmentChanged(e.Owner, e.Item.TemplateId));

        // The counter kinds, each credited through CreditCounter. UseSkill ignores auto-attacks (the swing is not a skill the player chose to use).
        events.Subscribe<CastResolved>(e =>
        {
            if (e.Caster is not PlayerActor caster || e.CastTemplate.Params.CastShape == CastShape.AutoAttack) return;
            CreditCounter(caster, QuestObjectiveKind.UseSkill, q => Matches(q, e.CastTemplate.TemplateId));
        });
        events.Subscribe<ItemSold>(e => CreditCounter(e.Seller, QuestObjectiveKind.Sell, q => Matches(q, e.TemplateId), e.Count));
        events.Subscribe<ItemBought>(e => CreditCounter(e.Buyer, QuestObjectiveKind.Buy, q => Matches(q, e.TemplateId), e.Count));
        events.Subscribe<ItemCrafted>(e => CreditCounter(e.Player, QuestObjectiveKind.Craft, q => Matches(q, e.ResultTemplateId), e.Count));
    }

    /// <summary>Whether a quest targets <paramref name="templateId"/> (an item or skill cast id, for the kinds that are <see cref="QuestObjectiveKindExtensions.ZeroMeansAny"/> plus Collect): its ObjectiveTemplateId equals it, or is 0 = any.</summary>
    private static bool Matches(QuestTemplate quest, int templateId) => quest.ObjectiveTemplateId == 0 || quest.ObjectiveTemplateId == templateId;

    /// <summary>
    /// An item was worn or taken off. An Equip quest's progress is the number of WORN matching items, and a Collect quest's is the number of
    /// UNEQUIPPED ones (<see cref="InventoryController.CountUnequipped"/>), so equipping or unequipping moves both: publishes
    /// <see cref="PlayerQuestsChanged"/> (QuestLog and nearby indicators, the one refresh path) when the owner has an Active Equip OR Collect quest matching the item.
    /// </summary>
    private void OnEquipmentChanged(PlayerActor owner, int templateId)
    {
        if (HasActiveLiveQuest(owner, QuestObjectiveKind.Equip, templateId) || HasActiveLiveQuest(owner, QuestObjectiveKind.Collect, templateId))
            _events.Publish(new PlayerQuestsChanged(owner));
    }

    /// <summary>Whether <paramref name="owner"/> has an Active quest of <paramref name="kind"/> that the item <paramref name="templateId"/> matters to (see <see cref="Matches"/>) — the guard that keeps a "live" kind's (Collect, Equip) bag/equipment event from doing any work for players without such a quest.</summary>
    private static bool HasActiveLiveQuest(PlayerActor owner, QuestObjectiveKind kind, int templateId)
    {
        foreach (var (questId, progress) in owner.Quests)
        {
            if (progress.State != QuestState.Active) continue;
            var quest = GameData.GetQuest(questId);
            if (quest?.ObjectiveKind == kind && Matches(quest, templateId)) return true;
        }
        return false;
    }

    /// <summary>
    /// The one place a persisted-counter objective is credited: every Active quest of <paramref name="kind"/> that
    /// <paramref name="matches"/> (and, when given, whose current <see cref="QuestProgress"/> passes <paramref name="gate"/>) gets
    /// <see cref="QuestProgress.Progress"/> = min(<see cref="QuestTemplate.ObjectiveCount"/>, Progress + <paramref name="amount"/>);
    /// a quest already at its target is skipped. Publishes <see cref="PlayerQuestsChanged"/> once, only if something moved.
    /// </summary>
    private void CreditCounter(PlayerActor player, QuestObjectiveKind kind, Func<QuestTemplate, bool> matches, int amount = 1, Func<QuestProgress, bool> gate = null)
    {
        var changed = false;
        foreach (var (questId, progress) in player.Quests)
        {
            if (progress.State != QuestState.Active) continue;
            var quest = GameData.GetQuest(questId);
            if (quest == null || quest.ObjectiveKind != kind || !matches(quest)) continue;
            if (progress.Progress >= quest.ObjectiveCount) continue;
            if (gate != null && !gate(progress)) continue;

            progress.Progress = Math.Min(quest.ObjectiveCount, progress.Progress + amount);
            changed = true;
        }

        if (changed) _events.Publish(new PlayerQuestsChanged(player));
    }

    /// <summary>Auto-approaches <paramref name="npc"/> (walking into range first if needed, same as gathering a resource node — see <see cref="InteractMovementController"/>) then publishes its dialogue state (offerable/turn-in-ready/in-progress quests) for the client to render. Also credits any active <see cref="QuestObjectiveKind.Talk"/> quest targeting <paramref name="npc"/>'s template once actually there — talking IS the objective for that kind, so credit happens here rather than needing a separate interact action. <paramref name="focusQuestId"/>, when set, is threaded straight onto the published <see cref="NpcDialogueOpened"/> — see that event's own doc comment for what it does to the resulting panel; null (the default) is the ordinary "show everything this NPC offers" behavior every existing caller still gets.</summary>
    public void OpenDialogue(PlayerActor viewer, NpcActor npc, int? focusQuestId = null) =>
        _interact.Start(viewer, npc, (actor, target) =>
        {
            var v = (PlayerActor)actor;
            var n = (NpcActor)target;
            if (CreditTalkObjective(v, n)) _events.Publish(new PlayerQuestsChanged(v));
            _events.Publish(new NpcDialogueOpened(v, n, focusQuestId));
        });

    /// <summary>Adds <paramref name="npc"/>'s id to every active Talk-quest's <see cref="QuestProgress.InteractedNpcIds"/> it matches (a plain <see cref="System.Collections.Generic.HashSet{T}"/> add, so re-talking to the same NPC instance is a no-op, not a double credit) — see <see cref="OpenDialogue"/>. Returns whether anything actually changed, so the caller only publishes <see cref="PlayerQuestsChanged"/> (refreshing the client's persistent quest log) when there's something new to show — same "only publish on real change" rule <see cref="OnActorDamaged"/> follows for Kill quests. Internal (not private) so <see cref="NpcInteractionController"/>'s single unified interact entry point can credit it directly too, without going through <see cref="OpenDialogue"/>'s own <see cref="InteractMovementController.Start"/> call a second time.</summary>
    internal static bool CreditTalkObjective(PlayerActor viewer, NpcActor npc)
    {
        var changed = false;
        foreach (var (questId, progress) in viewer.Quests)
        {
            if (progress.State != QuestState.Active) continue;
            var quest = GameData.GetQuest(questId);
            if (quest == null || quest.ObjectiveKind != QuestObjectiveKind.Talk) continue;
            if (quest.ObjectiveTemplateId != npc.Template.TemplateId) continue;
            if (progress.InteractedNpcIds.Count >= quest.ObjectiveCount) continue;

            changed |= progress.InteractedNpcIds.Add(npc.Id);
        }
        return changed;
    }

    /// <summary>The dialogue text to show for <paramref name="quest"/> while it's active — <see cref="QuestTemplate.InProgressDescription"/> if the giver has one authored, falling back to the same <see cref="QuestTemplate.Description"/> shown before it was accepted. Lets a quest-giver NPC react differently ("still waiting on you..." vs. the original pitch) without a whole dialogue-branching system.</summary>
    public static string ActiveDialogueText(QuestTemplate quest) => quest.InProgressDescription ?? quest.Description;

    /// <summary>
    /// The player-facing name of whatever <see cref="QuestTemplate.ObjectiveTemplateId"/> actually points at —
    /// purely a display convenience so the client can state the concrete Kill/Gather/Collect/Talk target
    /// (e.g. "Убить: Keltir") instead of leaving it to pure author-written <see cref="QuestTemplate.Description"/>
    /// prose, which doesn't always name it. Data-driven off the same id every other system already resolves
    /// it through (<see cref="GameData.GetNpc"/>/<see cref="GameData.GetResourceNode"/>/<see cref="GameData.GetItem"/>),
    /// so it works for every existing and future quest of these kinds with zero content changes. Null for
    /// <see cref="QuestObjectiveKind.Track"/> (its ObjectiveTemplateId is a <see cref="TrackSignTemplate.GroupId"/>,
    /// not a single named entity) or if the referenced template id doesn't resolve. Doesn't affect progress
    /// tracking at all — see <see cref="ProgressValue"/> for that. Equip/Sell/Buy/Craft name the item,
    /// <see cref="QuestObjectiveKind.UseSkill"/> the skill cast, <see cref="QuestObjectiveKind.EnterZone"/> the trigger row; null
    /// when the id is 0 ("any" — the client then shows only the verb) or does not resolve.
    /// </summary>
    public static string ObjectiveTargetName(QuestTemplate quest) => quest.ObjectiveKind.TargetTable() switch
    {
        // Id 0 ("any", or no objective) resolves to no row in any table, so it needs no special case here.
        QuestObjectiveTable.Npc => GameData.GetNpc(quest.ObjectiveTemplateId)?.Name,
        QuestObjectiveTable.Resource => GameData.GetResourceNode(quest.ObjectiveTemplateId)?.Name,
        QuestObjectiveTable.Item => GameData.GetItem(quest.ObjectiveTemplateId)?.Name,
        QuestObjectiveTable.Skill => GameData.GetSkillCast(quest.ObjectiveTemplateId)?.Name,
        QuestObjectiveTable.Trigger => GameData.GetTrigger(quest.ObjectiveTemplateId)?.Name,
        _ => null // None, Group (Track)
    };

    /// <summary>Every quest <paramref name="npc"/> gives out, regardless of a viewer's own state (offered/active/prereq-gated) — the one shared source both <see cref="PacketFactory.BuildDialoguePacket"/> and <see cref="GetIndicatorFor"/> filter/project from, so "which quests does this NPC give" is never independently re-derived.</summary>
    public static IEnumerable<QuestTemplate> QuestsGivenBy(NpcActor npc) => GameData.GetQuests().Where(q => q.GiverNpcTemplateId == npc.Template.TemplateId);

    /// <summary>The NpcTemplate id <paramref name="quest"/> is handed in to: <see cref="QuestTemplate.TurnInNpcTemplateId"/>, or the giver when that is 0 (the default — every quest authored before the field existed finishes where it started). The one place the "giver == finisher" assumption lives, so no caller compares against <see cref="QuestTemplate.GiverNpcTemplateId"/> for a turn-in.</summary>
    public static int TurnInNpcId(QuestTemplate quest) => quest.TurnInNpcTemplateId != 0 ? quest.TurnInNpcTemplateId : quest.GiverNpcTemplateId;

    /// <summary>Every quest <paramref name="npc"/> is the turn-in NPC of (see <see cref="TurnInNpcId"/>), regardless of a viewer's own state — the finisher-side sibling of <see cref="QuestsGivenBy"/>.</summary>
    public static IEnumerable<QuestTemplate> QuestsFinishedBy(NpcActor npc) => GameData.GetQuests().Where(q => TurnInNpcId(q) == npc.Template.TemplateId);

    /// <summary>The quests <paramref name="viewer"/> can act on at <paramref name="npc"/> right now: those it GIVES that are offerable, plus those it FINISHES that the viewer has accepted (in progress or ready), distinct by id. A giver whose accepted quest finishes elsewhere lists nothing for it. The single source for the gossip option list (<see cref="NpcInteractionController"/>) and the <c>NpcDialogue</c> packet (<see cref="PacketFactory.BuildDialoguePacket"/>).</summary>
    public static List<QuestTemplate> DialogueQuestsFor(PlayerActor viewer, NpcActor npc) =>
        QuestsGivenBy(npc).Where(q => IsOfferable(viewer, q))
            .Concat(QuestsFinishedBy(npc).Where(q => IsActive(viewer, q)))
            .GroupBy(q => q.Id).Select(g => g.First()).ToList();

    /// <summary>Whether <paramref name="quest"/> is currently active for <paramref name="viewer"/> AND its objective is already complete — the "ready to turn in" state. Promoted out of a <see cref="GetIndicatorFor"/> local function so <see cref="IndicatorFor"/> and <see cref="PacketFactory.BuildDialoguePacket"/>'s own <c>active</c> projection can reuse the identical check instead of each re-deriving it.</summary>
    public static bool IsReadyToTurnIn(PlayerActor viewer, QuestTemplate quest) =>
        viewer.Quests.TryGetValue(quest.Id, out var p) && p.State == QuestState.Active && IsObjectiveComplete(viewer, quest, p);

    /// <summary>Whether <paramref name="quest"/> is currently active for <paramref name="viewer"/> (accepted, not yet turned in — regardless of objective completion). Named with an "Is" prefix to avoid colliding with the <see cref="QuestState.Active"/> enum member already in scope wherever this is called. Promoted out of a <see cref="GetIndicatorFor"/> local function — see <see cref="IsReadyToTurnIn"/>'s own doc comment for why.</summary>
    public static bool IsActive(PlayerActor viewer, QuestTemplate quest) =>
        viewer.Quests.TryGetValue(quest.Id, out var p) && p.State == QuestState.Active;

    /// <summary>Whether <paramref name="quest"/> is currently offerable to <paramref name="viewer"/> — not yet accepted/completed AND its prerequisite (<see cref="PrereqMet"/>) is met; a repeatable quest (<see cref="QuestTemplate.Repeat"/>) is also offered again on a later UTC day than its last turn-in, a Rotating one only while on its board's slate (see <see cref="BountyBoard"/>); the day is always <see cref="TodayUtc"/> (the one clock, <see cref="WallClock.UtcNow"/>). Doesn't itself check <see cref="QuestTemplate.MinLevel"/> — see <see cref="GetIndicatorFor"/>/<see cref="IndicatorFor"/> for how the gold-vs-gray "!" distinction layers that on top, and <see cref="PacketFactory.BuildDialoguePacket"/>'s own <c>offerable</c> projection, which lists a below-level quest anyway (just flagged <c>meetsLevel: false</c>) rather than hiding it outright. Promoted out of a <see cref="GetIndicatorFor"/> local function — see <see cref="IsReadyToTurnIn"/>'s own doc comment for why.</summary>
    public static bool IsOfferable(PlayerActor viewer, QuestTemplate quest)
    {
        if (!PrereqMet(viewer, quest)) return false;
        if (!quest.IsRepeatable) return !viewer.Quests.ContainsKey(quest.Id);

        // Repeatable: a Rotating quest is only ever offered while it is on its board's slate (the first time included), and a quest
        // already taken is offered again only once it is Completed on an EARLIER UTC day (an Active one is simply in progress).
        var day = TodayUtc();
        if (quest.Repeat == QuestRepeat.Rotating && !BountyBoard.InSlate(quest, day)) return false;
        return !viewer.Quests.TryGetValue(quest.Id, out var progress) || (progress.State == QuestState.Completed && progress.CompletedDay < day);
    }

    /// <summary>The UTC day number (whole days since 1970-01-01 00:00 UTC) of <paramref name="utc"/> - the unit of the repeatable-quest rule, <see cref="QuestProgress.CompletedDay"/> and <see cref="BountyBoard.Slate"/>.</summary>
    public static int DayIndex(DateTimeOffset utc) => (int)(utc.ToUnixTimeSeconds() / 86400);

    /// <summary>Today's <see cref="DayIndex"/> on <see cref="WallClock.UtcNow"/> - the single "what day is it" every quest rule (offer, accept, turn-in stamp, indicators, dialogue) reads, so no caller passes a day around.</summary>
    public static int TodayUtc() => DayIndex(WallClock.UtcNow());

    /// <summary>
    /// The WoW-style "!"/"?" icon <paramref name="viewer"/> should see above <paramref name="npc"/> right
    /// now — <see cref="QuestIndicator.None"/> if <paramref name="npc"/> neither gives nor finishes any quest.
    /// A "?" belongs to a quest's FINISHER (<see cref="QuestsFinishedBy"/>) and a "!" to its GIVER
    /// (<see cref="QuestsGivenBy"/>): the giver of an accepted quest that finishes elsewhere shows nothing
    /// for it. Precedence
    /// (highest wins): a ready-to-turn-in active quest (<see cref="QuestIndicator.GoldQuestion"/>) beats an
    /// offerable quest at/above <see cref="QuestTemplate.MinLevel"/> (<see cref="QuestIndicator.GoldExclamation"/>)
    /// beats an active-but-not-yet-complete quest (<see cref="QuestIndicator.GrayQuestion"/>) beats an
    /// offerable quest below <see cref="QuestTemplate.MinLevel"/> (<see cref="QuestIndicator.GrayExclamation"/>).
    /// An offerable quest whose prerequisite (<see cref="PrereqMet"/>) isn't met never counts toward either
    /// exclamation case — it simply isn't offerable yet, same as <see cref="PacketFactory.BuildDialoguePacket"/>'s
    /// own <c>offerable</c> filter.
    /// </summary>
    public static QuestIndicator GetIndicatorFor(PlayerActor viewer, NpcActor npc)
    {
        if (npc.IsDead()) return QuestIndicator.None; // a body gives and takes no quests (also what a late viewer's NpcSpawn carries)
        var givenQuests = QuestsGivenBy(npc).ToList();
        var finishedQuests = QuestsFinishedBy(npc).ToList();
        if (givenQuests.Count == 0 && finishedQuests.Count == 0) return QuestIndicator.None;
        if (finishedQuests.Any(q => IsReadyToTurnIn(viewer, q))) return QuestIndicator.GoldQuestion;
        if (givenQuests.Any(q => IsOfferable(viewer, q) && viewer.Level >= q.MinLevel)) return QuestIndicator.GoldExclamation;
        if (finishedQuests.Any(q => IsActive(viewer, q))) return QuestIndicator.GrayQuestion;
        if (givenQuests.Any(q => IsOfferable(viewer, q) && viewer.Level < q.MinLevel)) return QuestIndicator.GrayExclamation;
        return QuestIndicator.None;
    }

    /// <summary>
    /// The single-quest sibling of <see cref="GetIndicatorFor"/> — identical precedence, but for one
    /// already-known <paramref name="quest"/> rather than aggregated across every quest an NPC gives.
    /// Used by the gossip menu (<see cref="NpcInteractionController"/>) to give each listed quest row its
    /// own icon, distinct from <see cref="GetIndicatorFor"/>'s own job of deciding the single floating
    /// "!"/"?" shown above an NPC out in the world before any menu is even open. Takes the NPC the menu
    /// belongs to: a "?" only counts at the quest's finisher, a "!" only at its giver.
    /// </summary>
    public static QuestIndicator IndicatorFor(PlayerActor viewer, NpcActor npc, QuestTemplate quest)
    {
        var isFinisher = TurnInNpcId(quest) == npc.Template.TemplateId;
        var isGiver = quest.GiverNpcTemplateId == npc.Template.TemplateId;
        if (isFinisher && IsReadyToTurnIn(viewer, quest)) return QuestIndicator.GoldQuestion;
        if (isGiver && IsOfferable(viewer, quest)) return viewer.Level >= quest.MinLevel ? QuestIndicator.GoldExclamation : QuestIndicator.GrayExclamation;
        if (isFinisher && IsActive(viewer, quest)) return QuestIndicator.GrayQuestion;
        return QuestIndicator.None;
    }

    /// <summary>
    /// Pushes a fresh <see cref="NpcQuestIndicatorChanged"/> for every quest-giving NPC currently near
    /// <paramref name="viewer"/> — the reactive half of the indicator feature, run whenever something that
    /// could change what <paramref name="viewer"/> sees just happened (a level-up, or any quest
    /// accept/turn-in/cancel, all of which already publish <see cref="PlayerQuestsChanged"/> uniformly — see
    /// this class's own constructor subscriptions). Scoped to <paramref name="viewer"/>'s own
    /// <see cref="SpatialGridController.GetNearby"/> radius, same as every other visibility/aggro sweep —
    /// never a global scan, never per-tick. Always publishes (even <see cref="QuestIndicator.None"/>) so a
    /// stale icon on the client gets cleared, same "resend the truth" convention <see cref="PlayerExpChanged"/>
    /// and friends already follow.
    /// </summary>
    private void RefreshNearbyIndicatorsFor(PlayerActor viewer)
    {
        if (viewer.Position == null) return;
        foreach (var entity in _grid.GetNearby(viewer.MapId, viewer.Position))
        {
            if (entity is not NpcActor npc) continue;
            if (!QuestsGivenBy(npc).Any() && !QuestsFinishedBy(npc).Any()) continue;
            _events.Publish(new NpcQuestIndicatorChanged(viewer, npc, GetIndicatorFor(viewer, npc)));
        }
    }

    /// <summary>Accepts <paramref name="questId"/> from <paramref name="npc"/> for <paramref name="player"/>. False (no state changed) if out of range, the NPC isn't this quest's giver, it's already accepted/completed, or its prerequisite (<see cref="QuestTemplate.RequiresQuestId"/>) isn't completed yet.</summary>
    public bool TryAcceptQuest(PlayerActor player, NpcActor npc, int questId)
    {
        var quest = GameData.GetQuest(questId);
        if (quest == null || quest.GiverNpcTemplateId != npc.Template.TemplateId) return false;
        if (!CombatController.InRange(player.Position, npc.Position, InteractRange)) return false;
        if (!IsOfferable(player, quest)) return false; // not accepted yet (or, for a repeatable, completed on an earlier day and on today's slate) and the prerequisite is met
        if (player.Level < quest.MinLevel) return false;

        BeginQuest(player, quest);
        _events.Publish(new NpcDialogueClosed(player, npc)); // success closes the dialogue window; every failed-accept return above sends nothing, so the window stays up
        return true;
    }

    /// <summary>The accept itself, after the checks of <see cref="TryAcceptQuest"/> / <see cref="TryAcceptAutoQuest"/>: a repeatable quest's Completed entry starts a fresh attempt in place, keeping its history (last completion day, times completed); the starting kit is handed out; <see cref="PlayerQuestsChanged"/> follows.</summary>
    private void BeginQuest(PlayerActor player, QuestTemplate quest)
    {
        if (!player.Quests.TryGetValue(quest.Id, out var progress)) player.Quests[quest.Id] = progress = new QuestProgress();
        progress.BeginAttempt();
        GrantKit(player, quest);
        _events.Publish(new PlayerQuestsChanged(player));
    }

    /// <summary>
    /// Accepts the AUTO quest <paramref name="questId"/> for <paramref name="player"/> with no NPC and no range check: the game itself offered it (<see cref="IsAutoOffered"/>), so the same
    /// conditions are re-checked here. False (no state changed) for an unknown or ordinary quest or one that is not offered to this player right now. After the accept it is an ordinary
    /// active quest: <see cref="TryTurnIn"/> hands it in at its <see cref="TurnInNpcId"/>.
    /// </summary>
    public bool TryAcceptAutoQuest(PlayerActor player, int questId)
    {
        if (GameData.GetQuest(questId) is not { } quest || !IsAutoOffered(player, quest)) return false;

        BeginQuest(player, quest);
        return true;
    }

    /// <summary>
    /// Whether the game offers the auto quest <paramref name="quest"/> to <paramref name="viewer"/> right now (false for an ordinary quest): the quest is offerable in the ordinary sense (<see cref="IsOfferable"/>:
    /// not taken yet, prerequisites completed), the viewer is at its <see cref="QuestTemplate.MinLevel"/>, has not taken <see cref="QuestAutoOffer.NotAfterQuestId"/>, and the trigger holds: at least
    /// <see cref="QuestAutoOffer.MinKills"/> kills or at least <see cref="QuestAutoOffer.MinMinutes"/> minutes since the character was created (either one; a character with no stored creation time is old
    /// enough); with neither set there is no trigger.
    /// </summary>
    public static bool IsAutoOffered(PlayerActor viewer, QuestTemplate quest)
    {
        if (quest.AutoOffer is not { } auto) return false;
        if (viewer.Level < quest.MinLevel || !IsOfferable(viewer, quest)) return false;
        if (auto.NotAfterQuestId != 0 && viewer.Quests.ContainsKey(auto.NotAfterQuestId)) return false;
        if (auto.MinKills <= 0 && auto.MinMinutes <= 0) return true;

        var enoughKills = auto.MinKills > 0 && viewer.Kills >= auto.MinKills;
        var oldEnough = auto.MinMinutes > 0 && (viewer.CreatedUtc is not { } created || (WallClock.UtcNow().UtcDateTime - created).TotalMinutes >= auto.MinMinutes);
        return enoughKills || oldEnough;
    }

    /// <summary>The auto quests offered to <paramref name="viewer"/> right now (<see cref="IsAutoOffered"/>), by id - the one list <see cref="RefreshAutoOffers"/> compares and <see cref="PacketFactory.BuildAutoQuestOffersPacket"/> sends.</summary>
    public static List<QuestTemplate> AutoOffersFor(PlayerActor viewer) =>
        GameData.GetQuests().Where(q => q.IsAuto && IsAutoOffered(viewer, q)).OrderBy(q => q.Id).ToList();

    /// <summary>Re-evaluates the auto quests offered to <paramref name="player"/> and publishes <see cref="AutoQuestsOffered"/> when the set differs from the one last announced (<see cref="PlayerActor.OfferedAutoQuestIds"/>). Called on every kill and level-up, on every quest change and by <see cref="AutoQuestOfferSweep"/>; the spawn burst sends the current list on its own.</summary>
    public void RefreshAutoOffers(PlayerActor player)
    {
        var offered = AutoOffersFor(player).Select(q => q.Id).ToHashSet();
        if (offered.SetEquals(player.OfferedAutoQuestIds)) return;

        player.OfferedAutoQuestIds = offered;
        _events.Publish(new AutoQuestsOffered(player));
    }

    /// <summary>Hands out <paramref name="quest"/>'s starting kit (<see cref="QuestTemplate.GrantItemTemplateIds"/>, one of each) on accept, skipping every item the player already owns — in the bag OR equipped — so cancelling and re-accepting (or owning the item from elsewhere) never duplicates it. The inventory packets follow from the usual <see cref="ItemAdded"/> events.</summary>
    private void GrantKit(PlayerActor player, QuestTemplate quest)
    {
        foreach (var templateId in quest.GrantItemTemplateIds ?? Array.Empty<int>())
        {
            if (player.Inventory.Items.Any(i => i.TemplateId == templateId)) continue;
            _inventory.AddItem(player, templateId, 1);
        }
    }

    /// <summary>Turns in <paramref name="questId"/> at <paramref name="npc"/>: grants gold/item/exp/skill reward (the skill via <see cref="SkillBookController.Grant"/>, after the exp so a level-up unlock is announced first), consumes any Collect-objective items, marks the quest completed. False (no state changed) if out of range, the NPC isn't this quest's turn-in NPC (<see cref="TurnInNpcId"/>: the giver unless the quest names another finisher), it isn't currently active, or its objective isn't met yet. On success publishes <see cref="NpcDialogueClosed"/> (the client closes its dialogue window); a failed turn-in sends nothing.</summary>
    public bool TryTurnIn(PlayerActor player, NpcActor npc, int questId)
    {
        var quest = GameData.GetQuest(questId);
        if (quest == null || TurnInNpcId(quest) != npc.Template.TemplateId) return false;
        if (!CombatController.InRange(player.Position, npc.Position, InteractRange)) return false;
        if (!player.Quests.TryGetValue(questId, out var progress) || progress.State != QuestState.Active) return false;
        if (!IsObjectiveComplete(player, quest, progress)) return false;

        if (quest.ObjectiveKind == QuestObjectiveKind.Collect && !_inventory.TryConsume(player, quest.ObjectiveTemplateId, quest.ObjectiveCount))
            return false; // shouldn't happen (IsObjectiveComplete just confirmed the count), but never half-complete a turn-in

        if (quest.RewardGold > 0)
        {
            player.Gold += quest.RewardGold;
            _events.Publish(new GoldChanged(player, player.Gold));
        }
        if (quest.RewardItemTemplateId > 0)
            _inventory.AddItem(player, quest.RewardItemTemplateId, Math.Max(1, quest.RewardItemCount));
        if (quest.RewardExp > 0)
            _levels.GrantExp(player, quest.RewardExp);
        if (quest.RewardSkillTemplateId > 0)
            _skillBook.Grant(player, quest.RewardSkillTemplateId);

        progress.State = QuestState.Completed;
        progress.CompletedDay = TodayUtc();
        progress.TimesCompleted++;
        _events.Publish(new PlayerQuestsChanged(player));
        _events.Publish(new NpcDialogueClosed(player, npc)); // success closes the dialogue window (a chained sequel from this NPC simply shows its '!' and opens on the next click)
        return true;
    }

    /// <summary>Abandons <paramref name="questId"/> for <paramref name="player"/>, discarding all progress — no range/NPC check, since giving up a quest doesn't require being anywhere near its giver. False (no state changed) if the quest isn't currently active (not accepted, or already completed).</summary>
    public bool TryCancelQuest(PlayerActor player, int questId)
    {
        if (!player.Quests.TryGetValue(questId, out var progress) || progress.State != QuestState.Active) return false;

        // Giving up a repeatable quest that was completed before puts its Completed entry back (its history is not progress to discard).
        if (progress.TimesCompleted > 0) progress.Restore();
        else player.Quests.Remove(questId);
        _events.Publish(new PlayerQuestsChanged(player));
        return true;
    }

    /// <summary>A quest's prerequisite is met once its primary <see cref="QuestTemplate.RequiresQuestId"/> (0 = none) is completed AND every one of its <see cref="QuestTemplate.ExtraRequiresQuestIds"/> (if any) is too — lets a finale require multiple independent branches to converge rather than just one linear chain.</summary>
    public static bool PrereqMet(PlayerActor player, QuestTemplate quest)
    {
        if (quest.RequiresQuestId != 0 && !IsQuestCompleted(player, quest.RequiresQuestId)) return false;
        if (quest.ExtraRequiresQuestIds != null)
            foreach (var requiredId in quest.ExtraRequiresQuestIds)
                if (!IsQuestCompleted(player, requiredId)) return false;
        return true;
    }

    private static bool IsQuestCompleted(PlayerActor player, int questId) =>
        player.Quests.TryGetValue(questId, out var req) && req.State == QuestState.Completed;

    public static bool IsObjectiveComplete(PlayerActor player, QuestTemplate quest, QuestProgress progress) =>
        quest.ObjectiveKind == QuestObjectiveKind.None || ProgressValue(player, quest, progress) >= quest.ObjectiveCount;

    /// <summary>The objective's required count as sent on the wire (<c>target</c>): <see cref="QuestTemplate.ObjectiveCount"/>, or 0 for a <see cref="QuestObjectiveKind.None"/> quest whatever its data says (it has no objective, so it is always 0/0).</summary>
    public static int ObjectiveTarget(QuestTemplate quest) => quest.ObjectiveKind == QuestObjectiveKind.None ? 0 : quest.ObjectiveCount;

    /// <summary>Current objective progress, clamped to <see cref="QuestTemplate.ObjectiveCount"/> — the persisted counter for a Kill or Gather quest (both just count qualifying actions), the distinct-NPCs-talked-to count for a Talk quest, or the player's live inventory count for a Collect quest, or the number of currently equipped matching items for an Equip quest. Always 0 for a <see cref="QuestObjectiveKind.None"/> quest (no objective; ready from the moment it is accepted, see <see cref="IsObjectiveComplete"/>). Every kind is listed explicitly: the fallback must never silently mean "Collect" for a kind added later.</summary>
    public static int ProgressValue(PlayerActor player, QuestTemplate quest, QuestProgress progress) => quest.ObjectiveKind switch
    {
        QuestObjectiveKind.None => 0,
        QuestObjectiveKind.Kill or QuestObjectiveKind.Gather or QuestObjectiveKind.Track
            or QuestObjectiveKind.UseSkill or QuestObjectiveKind.Sell or QuestObjectiveKind.Buy or QuestObjectiveKind.Craft or QuestObjectiveKind.EnterZone
            => Math.Min(quest.ObjectiveCount, progress.Progress),
        QuestObjectiveKind.Talk => Math.Min(quest.ObjectiveCount, progress.InteractedNpcIds.Count),
        QuestObjectiveKind.Collect => Math.Min(quest.ObjectiveCount, InventoryController.CountUnequipped(player, quest.ObjectiveTemplateId)),
        QuestObjectiveKind.Equip => Math.Min(quest.ObjectiveCount, player.Inventory.Items.Count(i => i.Slot != null && Matches(quest, i.TemplateId))),
        _ => 0
    };

    /// <summary>Credits every active Kill-quest targeting the dead NPC's template to whoever landed the killing blow — same last-hit-only rule the rest of combat uses, no separate damage-contribution tracking.</summary>
    private void OnActorDamaged(ActorDamaged e)
    {
        if (!e.TargetDied || e.Attacker is not PlayerActor killer || e.Target is not NpcActor npc) return;

        CreditCounter(killer, QuestObjectiveKind.Kill, q => q.ObjectiveTemplateId == npc.Template.TemplateId);
    }

    /// <summary>Credits every active Gather-quest targeting the gathered node's template — same "persisted counter, one per qualifying action" shape as <see cref="OnActorDamaged"/>'s Kill credit, just triggered by <see cref="GatherCompleted"/> instead of a kill.</summary>
    private void OnGatherCompleted(GatherCompleted e) =>
        CreditCounter(e.Player, QuestObjectiveKind.Gather, q => q.ObjectiveTemplateId == e.Node.Template.TemplateId);

    /// <summary>
    /// The former <c>TrackingController</c>'s consumer-side half — a <see cref="TriggerEntered"/> whose row
    /// isn't a <see cref="TriggerSubType.Discover"/> one (i.e. every Hazard/Trigger-typed row, and the two
    /// click-only Fixture SubTypes, which are never swept in the first place) is a no-op here. For a
    /// matching Discover row, publishes <see cref="TrackSignDiscovered"/> unconditionally — the clue-text
    /// popup reaches the approaching player regardless of quest state, same "ambient environmental flavor"
    /// treatment the old dedicated event always got — then runs <see cref="CreditTrackProgress"/>. A
    /// <see cref="TriggerSubType.ZoneEnter"/>/<see cref="TriggerSubType.PointEnter"/> row instead credits every
    /// active <see cref="QuestObjectiveKind.EnterZone"/> quest naming that row's TemplateId (once per entry — the sweep only
    /// publishes the outside-to-inside transition); every other SubType is a no-op here.
    /// </summary>
    private void OnTriggerEntered(TriggerEntered e)
    {
        var row = e.Row;
        if (row.SubType.IsPlace())
        {
            CreditCounter(e.Player, QuestObjectiveKind.EnterZone, q => q.ObjectiveTemplateId == row.TemplateId);
            return;
        }
        if (row.SubType != TriggerSubType.Discover) return;

        _events.Publish(new TrackSignDiscovered(e.Player, row.Params.GroupId, row.Params.PointOrder, row.Value));
        CreditTrackProgress(e.Player, row.Params.GroupId, row.Params.PointOrder);
    }

    /// <summary>Credits every active Track-quest whose group matches, but only if this sign is exactly the next one expected in order (<see cref="QuestProgress.Progress"/> + 1 == <paramref name="pointOrder"/>) — stumbling on sign 3 before 1/2 doesn't count yet, same "read the trail in sequence" reasoning the old <c>TrackSignTemplate</c>'s doc comment gave. Same persisted-counter shape as <see cref="OnActorDamaged"/>/<see cref="OnGatherCompleted"/>, just gated by order instead of a plain "any qualifying action" credit.</summary>
    private void CreditTrackProgress(PlayerActor player, int groupId, int pointOrder) =>
        CreditCounter(player, QuestObjectiveKind.Track, q => q.ObjectiveTemplateId == groupId, gate: progress => progress.Progress + 1 == pointOrder);
}
