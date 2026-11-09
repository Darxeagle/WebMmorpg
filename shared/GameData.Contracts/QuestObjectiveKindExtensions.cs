/// <summary>Which table a <see cref="QuestTemplate.ObjectiveTemplateId"/> points into — see <see cref="QuestObjectiveKindExtensions.TargetTable"/>.</summary>
public enum QuestObjectiveTable
{
    /// <summary>No named target: <see cref="QuestObjectiveKind.None"/> (no objective, id 0).</summary>
    None,
    /// <summary>An NpcTemplate row (a location row, offset by LocationSync).</summary>
    Npc,
    /// <summary>A ResourceNodeTemplate row (a location row).</summary>
    Resource,
    /// <summary>An ItemTemplate row (a location row).</summary>
    Item,
    /// <summary>A GLOBAL skill_casts.json TemplateId — never location-offset.</summary>
    Skill,
    /// <summary>A Triggers row (a location row).</summary>
    Trigger,
    /// <summary>A free-standing <see cref="TrackSignTemplate.GroupId"/> number, not a row id: no name, never offset.</summary>
    Group
}

/// <summary>
/// The one place that knows, per <see cref="QuestObjectiveKind"/>, what <see cref="QuestTemplate.ObjectiveTemplateId"/> means.
/// <c>QuestController.ObjectiveTargetName</c>, LocationSync's <c>IdOffset</c> and <c>ConfigBuilder.Validate</c> switch on it
/// instead of each re-listing the kinds. Both members throw for a kind they do not list, so a newly added kind fails loudly
/// (and in <c>QuestObjectiveKindExtensionsTests</c>) instead of being silently handled as some other kind.
/// </summary>
public static class QuestObjectiveKindExtensions
{
    /// <summary>The table <see cref="QuestTemplate.ObjectiveTemplateId"/> of a quest of this kind refers to.</summary>
    public static QuestObjectiveTable TargetTable(this QuestObjectiveKind kind) => kind switch
    {
        QuestObjectiveKind.None => QuestObjectiveTable.None,
        QuestObjectiveKind.Kill or QuestObjectiveKind.Talk => QuestObjectiveTable.Npc,
        QuestObjectiveKind.Gather => QuestObjectiveTable.Resource,
        QuestObjectiveKind.Collect or QuestObjectiveKind.Equip or QuestObjectiveKind.Sell or QuestObjectiveKind.Buy or QuestObjectiveKind.Craft => QuestObjectiveTable.Item,
        QuestObjectiveKind.UseSkill => QuestObjectiveTable.Skill,
        QuestObjectiveKind.EnterZone => QuestObjectiveTable.Trigger,
        QuestObjectiveKind.Track => QuestObjectiveTable.Group,
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, "Quest objective kind has no TargetTable entry; add it to QuestObjectiveKindExtensions.")
    };

    /// <summary>Whether <see cref="QuestTemplate.ObjectiveTemplateId"/> 0 means "any" for this kind (Equip/UseSkill/Sell/Buy/Craft) rather than a missing target.</summary>
    public static bool ZeroMeansAny(this QuestObjectiveKind kind) => kind switch
    {
        QuestObjectiveKind.Equip or QuestObjectiveKind.UseSkill or QuestObjectiveKind.Sell or QuestObjectiveKind.Buy or QuestObjectiveKind.Craft => true,
        QuestObjectiveKind.None or QuestObjectiveKind.Kill or QuestObjectiveKind.Talk or QuestObjectiveKind.Gather or QuestObjectiveKind.Collect
            or QuestObjectiveKind.Track or QuestObjectiveKind.EnterZone => false,
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, "Quest objective kind has no ZeroMeansAny entry; add it to QuestObjectiveKindExtensions.")
    };
}
