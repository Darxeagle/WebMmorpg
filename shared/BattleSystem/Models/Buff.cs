public class Buff
{
    public string Id = "";
    public bool IsUnique = true;
    public int StacksMax = 1;
    public Stats StatsBase;
    public Stats StatsPerStack;
    public List<Trigger> Triggers = new();
    public List<Subject> Subjects = new();

    /// <summary>Tags this buff as an engine-recognized status effect (Root/Fear/Charging/Slow) — see <see cref="StatusEffectKind"/>'s own doc comment. Null (default) for a plain stat/DoT buff like rallying_cry_buff.</summary>
    public StatusEffectKind? StatusEffect;

    /// <summary>
    /// Not present in the turn-based source — the ported engine ticks OnTick on a real-seconds cadence
    /// instead of once per turn, so each buff needs its own interval. Defaults to 1s (matching "one old
    /// turn ~= one second," per the user's own framing of the port). See UnitModel/FighterModel.Step.
    /// </summary>
    public float TickIntervalSeconds = 1f;
}
