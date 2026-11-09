using System.Collections.Generic;

/// <summary>
/// Precomputed skill tooltip text (see <see cref="SkillTooltipFormatter"/>), keyed by
/// <see cref="SkillCastTemplate.TemplateId"/> — built once at startup in <see cref="Program"/>, right
/// after <see cref="BattleContext"/> is populated (skill_casts.json's own rows load into
/// <see cref="GameData"/> slightly earlier, so this can't happen inside <see cref="GameData.Load"/>
/// itself — the engine's Skill/Buff definitions it reads aren't in context yet at that point). Static,
/// same "nothing to inject but a value computed once at startup" reasoning <see cref="GameData"/>'s own
/// doc comment gives for its own static design.
/// </summary>
public static class SkillTooltipCache
{
    private static Dictionary<int, List<SkillTooltipFormatter.Line>?> _byTemplateId = new();

    public static void Build(BattleContext context)
    {
        var map = new Dictionary<int, List<SkillTooltipFormatter.Line>?>();
        foreach (var template in GameData.GetSkillCasts())
        {
            map[template.TemplateId] = context.TryGetSkill(template.SkillId, out var skill)
                ? SkillTooltipFormatter.Describe(skill, context)
                : null;
        }
        _byTemplateId = map;
    }

    public static List<SkillTooltipFormatter.Line>? Get(int templateId) =>
        _byTemplateId.TryGetValue(templateId, out var lines) ? lines : null;
}
