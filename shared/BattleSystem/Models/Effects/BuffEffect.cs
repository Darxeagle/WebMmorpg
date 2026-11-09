/// <summary>Type is either Buff or Debuff — the same shape, distinguished only by the Type field.</summary>
public class BuffEffect : Effect
{
    public string BuffId = "";
    public StatValue Stacks;
    public StatValue Duration;
    public StatValue Power;
}
