/// <summary>
/// "How a skill is cast" — mana cost, cooldown, cast time, range — kept separate from the skill's own combat
/// math (<see cref="BattleContext.GetSkill"/>'s Skill/Trigger/Effect tree, see <c>shared/BattleSystem</c>),
/// the same split <c>D:\Projects\Claude\RPG\BattleSystem\SkillSystem.md</c> draws between "what a skill does"
/// (the engine's job) and "how it's invoked" (this template's job, <see cref="SkillsController"/>'s to
/// enforce). <paramref name="SkillId"/> is the join key into <see cref="BattleContext.GetSkill"/> —
/// deliberately a separate string identity from <paramref name="TemplateId"/> (the network-facing int every
/// client CastSkillStart packet actually sends) so the engine content and its cast profile can be
/// authored/versioned independently even though today's Sheet keeps them 1:1. <paramref name="Class"/> is
/// descriptive metadata (e.g. "Warrior"/"Mage"; "Combat" = the auto-attacks, "Monster" = NPC-only skills) —
/// there's no player-class system, so <see cref="SkillsController"/> doesn't gate a cast on it; what a player
/// may cast is decided by <see cref="SkillCastParams.UnlockLevel"/> and grants (see <see cref="SkillBookController"/>).
/// Authored in the "WebrpgConfig" Google Sheet's SkillCasts tab, synced to <c>Data/config/skill_casts.json</c>
/// by the GameDataSync tool.
/// </summary>
/// <param name="Params">
/// Everything else — targeting flags, projectile numbers, and the bespoke per-skill orchestration numbers a
/// handful of skills need — see <see cref="SkillCastParams"/>. A row that leaves its Sheet <c>Params</c> cell
/// blank normalizes to <c>new SkillCastParams()</c> rather than null.
/// </param>
public record SkillCastTemplate(
    int TemplateId,
    string SkillId,
    string Name,
    string Class,
    int ManaCost,
    long CastTimeMs,
    long CooldownMs,
    double Range,
    SkillCastParams Params = null)
{
    public SkillCastParams Params { get; init; } = Params ?? new SkillCastParams();

    /// <summary>Whether this template is a skill a PLAYER can learn and put on the hotbar: everything except the <c>Combat</c> auto-attack templates (always available) and <c>Monster</c>-only skills. The one definition shared by the server's skill book and LocationSync's quest-reward validation.</summary>
    public bool IsPlayerSkill() => Class != "Combat" && Class != "Monster";
}
