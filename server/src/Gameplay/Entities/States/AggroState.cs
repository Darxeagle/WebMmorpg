/// <summary>
/// An NPC's current aggro target, if any — same plain-mutable-POCO convention as <see cref="MovementState"/>/
/// <see cref="HealthState"/>. Set/cleared from exactly one place, <see cref="AttackBehavior.Enter"/>/
/// <see cref="AttackBehavior.Exit"/>, since every fight (whichever behavior delegated into it) passes
/// through there — so <see cref="IsAggroed"/> is accurate for any NPC without every aggro-triggering call
/// site needing to remember to update it. Read by <see cref="AggroController.AlertAllies"/> to skip an ally
/// that's already engaged, same purpose <see cref="NpcBehaviorStack.IsFighting"/> already served for
/// <see cref="PoiSpawnerController"/>'s own pack-alert loop.
/// </summary>
public class AggroState
{
    public IActor Target { get; set; }
    public bool IsAggroed => Target != null;
}
