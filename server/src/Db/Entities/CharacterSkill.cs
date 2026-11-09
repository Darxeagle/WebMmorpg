/// <summary>One skill a character was GRANTED outside the level curve (a quest's <see cref="QuestTemplate.RewardSkillTemplateId"/>) — a <see cref="SkillCastTemplate.TemplateId"/>. Level unlocks are never stored (derived from <see cref="Character.Level"/>, see <see cref="SkillBookController"/>), so retuning an unlock level needs no data fix. Replaced wholesale by <see cref="PlayerService.PersistSkillsAsync"/>, the same pattern as <see cref="CharacterQuest"/>.</summary>
public class CharacterSkill
{
    public int Id { get; set; }
    public int CharacterId { get; set; }
    public int SkillTemplateId { get; set; }
}
