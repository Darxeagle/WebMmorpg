public class Subject
{
    public SubjectType Type;
    public EffectCategory? TargetCategory;              // null = any category
    public List<EffectType> TargetEffectTypes = new();  // empty = any type
    public List<EffectTag> TargetEffectTags = new();    // empty = any tags (all listed tags must be present)
    public List<Modifier> Modifiers = new();
}
