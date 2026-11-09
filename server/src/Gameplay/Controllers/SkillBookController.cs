using System.Collections.Generic;
using System.Linq;

/// <summary>
/// Gameplay-owned policy for which skills a PLAYER knows — the same "pure mutation plus domain events, no DB or
/// network" role <see cref="LevelController"/> plays for XP. "Known" is derived, not stored: a skill is known when
/// its <see cref="SkillCastParams.UnlockLevel"/> is 0 (from the start), or positive and the player's level has
/// reached it, or the template id is in <see cref="PlayerActor.GrantedSkills"/> (a quest reward — the only stored
/// part, see <see cref="PlayerService"/>). <c>UnlockLevel -1</c> means "grant only". Reaching an unlock level
/// publishes <see cref="SkillLearned"/> (source <see cref="SourceLevel"/>) from the <see cref="PlayerLeveledUp"/>
/// subscription below; <see cref="Grant"/> publishes it with source <see cref="SourceQuest"/>. The cast gate itself
/// lives in <see cref="SkillsController.CanCast"/> (it owns the <see cref="SkillConfig.EnforceLearnedSkills"/> flag);
/// this class only answers "does the player know it".
/// </summary>
public class SkillBookController
{
    public const string SourceLevel = "level";
    public const string SourceQuest = "quest";

    private readonly GameEventBus _events;

    public SkillBookController(GameEventBus events)
    {
        _events = events;
        events.Subscribe<PlayerLeveledUp>(OnLeveledUp);
    }

    /// <summary>Whether <paramref name="player"/> knows <paramref name="skill"/>: see this class's doc comment for the rule.</summary>
    public static bool Knows(PlayerActor player, SkillCastTemplate skill)
    {
        var unlock = skill.Params?.UnlockLevel ?? 0;
        return unlock == 0 || UnlocksBetween(unlock, 0, player.Level) || player.GrantedSkills.Contains(skill.TemplateId);
    }

    /// <summary>The template ids of every player skill <paramref name="player"/> currently knows, ascending — the body of the <c>LearnedSkills</c> packet.</summary>
    public static List<int> LearnedIds(PlayerActor player) =>
        GameData.GetSkillCasts().Where(ct => ct.IsPlayerSkill() && Knows(player, ct)).Select(ct => ct.TemplateId).OrderBy(id => id).ToList();

    /// <summary>
    /// The player skills whose <see cref="SkillCastParams.UnlockLevel"/> lies in (<paramref name="fromLevel"/>, <paramref name="toLevel"/>], i.e. the ones a hero going from
    /// <paramref name="fromLevel"/> to <paramref name="toLevel"/> gets by levelling, in unlock order. Skills known from the start (unlock level 0) and grant-only ones (-1) are never in it,
    /// however low <paramref name="fromLevel"/> is. Pure game data: whether this player got one of them from a quest earlier is not looked at. With <see cref="Knows"/> and
    /// <see cref="OnLeveledUp"/> this is the only place that says what "unlocked by level" means.
    /// </summary>
    public static List<SkillCastTemplate> SkillsUnlockedBetween(int fromLevel, int toLevel) =>
        GameData.GetSkillCasts()
            .Where(ct => ct.IsPlayerSkill() && UnlocksBetween(ct.Params?.UnlockLevel ?? 0, fromLevel, toLevel))
            .OrderBy(ct => ct.Params.UnlockLevel).ThenBy(ct => ct.TemplateId)
            .ToList();

    private static bool UnlocksBetween(int unlockLevel, int fromLevel, int toLevel) => unlockLevel > 0 && unlockLevel > fromLevel && unlockLevel <= toLevel;

    /// <summary>
    /// Teaches <paramref name="player"/> the skill <paramref name="templateId"/> regardless of its unlock level (a quest
    /// reward). False, nothing changed or published, if the template does not exist, is not a player skill, or the player
    /// already knows it (by level or an earlier grant). Otherwise adds it to <see cref="PlayerActor.GrantedSkills"/> and
    /// publishes <see cref="SkillLearned"/> with source <see cref="SourceQuest"/>.
    /// </summary>
    public bool Grant(PlayerActor player, int templateId)
    {
        var skill = GameData.GetSkillCast(templateId);
        if (skill == null || !skill.IsPlayerSkill() || Knows(player, skill)) return false;

        player.GrantedSkills.Add(templateId);
        _events.Publish(new SkillLearned(player, skill, SourceQuest, player.Level));
        return true;
    }

    /// <summary>Publishes <see cref="SkillLearned"/> for every player skill whose unlock level is exactly the level just reached and that the player did not already get from a quest. Runs once per level gained, so a multi-level XP grant announces each level's skills in order.</summary>
    private void OnLeveledUp(PlayerLeveledUp e)
    {
        foreach (var skill in SkillsUnlockedBetween(e.NewLevel - 1, e.NewLevel))
        {
            if (e.Owner.GrantedSkills.Contains(skill.TemplateId)) continue;
            _events.Publish(new SkillLearned(e.Owner, skill, SourceLevel, e.NewLevel));
        }
    }
}
