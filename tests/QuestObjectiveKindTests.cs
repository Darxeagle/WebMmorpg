using System;
using System.Linq;
using Xunit;

/// <summary>
/// Guards the one definition of "what a quest's ObjectiveTemplateId points at" (<see cref="QuestObjectiveKindExtensions"/>):
/// a newly added <see cref="QuestObjectiveKind"/> with no entry there fails here, loudly, instead of being silently
/// shifted/validated/named as some other kind by QuestController, IdOffset or ConfigBuilder.
/// </summary>
public class QuestObjectiveKindTests
{
    public static TheoryData<QuestObjectiveKind> AllKinds()
    {
        var data = new TheoryData<QuestObjectiveKind>();
        foreach (var k in Enum.GetValues<QuestObjectiveKind>()) data.Add(k);
        return data;
    }

    [Theory]
    [MemberData(nameof(AllKinds))]
    public void EveryKind_HasATargetTableAndAZeroMeansAnyEntry(QuestObjectiveKind kind)
    {
        Assert.True(Enum.IsDefined(kind.TargetTable()));
        _ = kind.ZeroMeansAny();
    }

    [Fact]
    public void UnlistedKind_Throws_InsteadOfFallingBackToSomeOtherKind()
    {
        var bogus = (QuestObjectiveKind)9999;
        Assert.Throws<ArgumentOutOfRangeException>(() => bogus.TargetTable());
        Assert.Throws<ArgumentOutOfRangeException>(() => bogus.ZeroMeansAny());
        var quest = new QuestTemplate(5, "q", "d", 7, 0, bogus, 9, 1, 0);
        Assert.Throws<ArgumentOutOfRangeException>(() => IdOffset.Offset(quest, 2_000_000));
    }

    [Fact]
    public void ZeroMeansAny_IsOnlyForTheKindsWhoseTargetIsAnItemOrSkill()
    {
        foreach (var k in Enum.GetValues<QuestObjectiveKind>().Where(k => k.ZeroMeansAny()))
            Assert.Contains(k.TargetTable(), new[] { QuestObjectiveTable.Item, QuestObjectiveTable.Skill });
    }
}
