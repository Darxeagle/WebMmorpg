using System.Collections.Generic;
using System.Globalization;
using System.Linq;

/// <summary>
/// Gameplay-owned policy for a character's lasting accomplishments — the Discovery Log and the achievements — the same "pure mutation plus domain
/// events, no DB or network" role <see cref="SkillBookController"/> plays for skills. Both are recorded as <see cref="PlayerActor.Milestones"/>
/// (<see cref="MilestoneKind.Discovery"/> / <see cref="MilestoneKind.Achievement"/>), persisted append-only by <see cref="PlayerService"/> off the
/// two events published here (<see cref="PlayerDiscovered"/>, <see cref="AchievementUnlocked"/>).
/// <para>
/// DISCOVERY: every trigger row whose SubType is a place (<see cref="TriggerSubTypeExtensions.IsPlace"/>: ZoneEnter or PointEnter) is a
/// discoverable place — the SAME rows the <see cref="QuestObjectiveKind.EnterZone"/> quest objective points at (one row serves both: a quest may
/// ask for it, and walking into it also logs it). <see cref="TriggerTemplate.Name"/> is the place name and <see cref="TriggerTemplate.Value"/>
/// the XP paid, once per character, on the first <see cref="TriggerEntered"/> (re-entry pays nothing); the XP goes through
/// <see cref="LevelController.GrantExp"/>, so it stops at the level cap.
/// </para>
/// <para>
/// ACHIEVEMENTS: the code table <see cref="Achievements.All"/>; each row unlocks once, on the domain event its
/// <see cref="AchievementCondition"/> names (kills from <see cref="ActorDamaged"/>, crafts, quest completion, level-ups, the log being complete).
/// </para>
/// </summary>
public class ProgressionController
{
    private readonly GameEventBus _events;
    private readonly LevelController _levels;

    public ProgressionController(GameEventBus events, LevelController levels)
    {
        _events = events;
        _levels = levels;

        events.Subscribe<TriggerEntered>(OnTriggerEntered);
        events.Subscribe<ActorDamaged>(OnActorDamaged);
        events.Subscribe<ItemCrafted>(e => Evaluate(e.Player, AchievementCondition.Craft));
        events.Subscribe<PlayerQuestsChanged>(e => Evaluate(e.Owner, AchievementCondition.QuestCompleted));
        events.Subscribe<PlayerLeveledUp>(e =>
        {
            Evaluate(e.Owner, AchievementCondition.ReachLevel);
            Evaluate(e.Owner, AchievementCondition.ReachMaxLevel);
        });
        events.Subscribe<PlayerDiscovered>(e => Evaluate(e.Owner, AchievementCondition.DiscoveryLogComplete));
    }

    // ---- the Discovery Log's data (shared by the packet builders) ----------------------------------------------------

    /// <summary>Every discoverable place of <paramref name="mapId"/> (the ZoneEnter/PointEnter rows), ascending template id — the entries of the Discovery Log and its <c>total</c>.</summary>
    public static List<TriggerTemplate> DiscoveryRows(string mapId) =>
        GameData.GetTriggers().Where(row => row.SubType.IsPlace() && row.LocationMapId == mapId).OrderBy(row => row.TemplateId).ToList();

    /// <summary>The XP <paramref name="place"/> pays on its first visit: its <see cref="TriggerTemplate.Value"/> read as a whole number; 0 when blank, not a number or negative.</summary>
    public static int PlaceXp(TriggerTemplate place) =>
        int.TryParse(place.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var xp) && xp > 0 ? xp : 0;

    /// <summary>Whether <paramref name="player"/> has discovered every place of their map (and the map has at least one) — the "log complete" achievement's condition.</summary>
    public static bool IsLogComplete(PlayerActor player)
    {
        var rows = DiscoveryRows(player.MapId);
        return rows.Count > 0 && rows.All(row => player.HasMilestone(MilestoneKind.Discovery, row.TemplateId));
    }

    // ---- discovery ---------------------------------------------------------------------------------------------------

    /// <summary>First entry into a place: record the milestone, pay the XP, publish <see cref="PlayerDiscovered"/>. A repeat entry (the milestone already exists) does nothing at all.</summary>
    private void OnTriggerEntered(TriggerEntered e)
    {
        if (!e.Row.SubType.IsPlace() || !e.Player.AddMilestone(MilestoneKind.Discovery, e.Row.TemplateId)) return;

        // The event carries the XP the level system really credited (0 at the cap), so no client re-derives the cap rule; the log's entries keep the nominal PlaceXp.
        var nominal = PlaceXp(e.Row);
        var granted = nominal > 0 ? _levels.GrantExp(e.Player, nominal) : 0;
        _events.Publish(new PlayerDiscovered(e.Player, e.Row, granted));
    }

    // ---- achievements ------------------------------------------------------------------------------------------------

    /// <summary>The killing blow on an NPC, by a player (the same last-hit-only rule quest kill credit uses): evaluates the any-kill and the per-template kill achievements.</summary>
    private void OnActorDamaged(ActorDamaged e)
    {
        if (!e.TargetDied || e.Attacker is not PlayerActor killer || e.Target is not NpcActor npc) return;

        Evaluate(killer, AchievementCondition.KillAny);
        Evaluate(killer, AchievementCondition.KillTemplate, npc.Template.TemplateId);
    }

    /// <summary>
    /// Unlocks every not-yet-unlocked achievement of <paramref name="condition"/> that <paramref name="player"/> now satisfies, each once (the milestone is
    /// recorded before <see cref="AchievementUnlocked"/> is published). <paramref name="eventValue"/> is what the triggering event carries for the
    /// conditions that need it (the killed NPC's template id); the state conditions (quest, level, log) read the player instead.
    /// </summary>
    private void Evaluate(PlayerActor player, AchievementCondition condition, int eventValue = 0)
    {
        foreach (var achievement in Achievements.All)
        {
            if (achievement.Condition != condition || player.HasMilestone(MilestoneKind.Achievement, achievement.Id)) continue;
            if (!IsMet(player, achievement, eventValue)) continue;

            player.AddMilestone(MilestoneKind.Achievement, achievement.Id);
            _events.Publish(new AchievementUnlocked(player, achievement));
        }
    }

    private bool IsMet(PlayerActor player, AchievementTemplate achievement, int eventValue) => achievement.Condition switch
    {
        AchievementCondition.KillAny or AchievementCondition.Craft => true, // the event itself is the whole condition
        AchievementCondition.KillTemplate => achievement.Arg == eventValue,
        AchievementCondition.QuestCompleted => player.Quests.TryGetValue(achievement.Arg, out var quest) && quest.State == QuestState.Completed,
        AchievementCondition.ReachLevel => player.Level >= achievement.Arg, // >= so a skipped threshold is still caught by a later level-up
        AchievementCondition.ReachMaxLevel => _levels.IsAtMaxLevel(player), // the cap comes from the level system's own config, never a literal here
        AchievementCondition.DiscoveryLogComplete => IsLogComplete(player),
        _ => false
    };
}
