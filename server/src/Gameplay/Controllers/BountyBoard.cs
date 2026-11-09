using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>
/// The rotating-bounty rule, pure and stateless: which <see cref="QuestRepeat.Rotating"/> quests a board offers on a given UTC day. The pool is
/// every Rotating quest of one giver NPC (so each board NPC has its own slate), sorted by id; the slate is <c>count</c> consecutive pool
/// entries starting at <c>(dayIndex * count) % N</c>, wrapping around the end. The same for every player, nothing is stored, and it only
/// changes when the UTC day (see <see cref="QuestController.DayIndex"/>) does.
/// </summary>
public static class BountyBoard
{
    /// <summary>How many bounties a board offers per day.</summary>
    public const int SlateSize = 3;

    /// <summary>
    /// The slate for <paramref name="dayIndex"/>: <paramref name="count"/> consecutive entries of <paramref name="poolSortedById"/> from
    /// <c>(dayIndex * count) % N</c>, wrapping. A pool of <paramref name="count"/> or fewer quests is returned whole (no repeats inside one slate).
    /// </summary>
    public static IReadOnlyList<QuestTemplate> Slate(IReadOnlyList<QuestTemplate> poolSortedById, int dayIndex, int count = SlateSize)
    {
        var n = poolSortedById.Count;
        if (n == 0 || count <= 0) return Array.Empty<QuestTemplate>();
        if (n <= count) return poolSortedById;

        var start = (int)((long)dayIndex * count % n);
        if (start < 0) start += n;
        var slate = new QuestTemplate[count];
        for (var i = 0; i < count; i++) slate[i] = poolSortedById[(start + i) % n];
        return slate;
    }

    /// <summary>The pool of <paramref name="giverNpcTemplateId"/>'s board: every Rotating quest it gives, sorted by id.</summary>
    public static List<QuestTemplate> Pool(int giverNpcTemplateId) =>
        GameData.GetQuests().Where(q => q.Repeat == QuestRepeat.Rotating && q.GiverNpcTemplateId == giverNpcTemplateId).OrderBy(q => q.Id).ToList();

    /// <summary>Whether the Rotating <paramref name="quest"/> is on its giver's slate for <paramref name="dayIndex"/>.</summary>
    public static bool InSlate(QuestTemplate quest, int dayIndex) =>
        Slate(Pool(quest.GiverNpcTemplateId), dayIndex).Any(q => q.Id == quest.Id);
}
