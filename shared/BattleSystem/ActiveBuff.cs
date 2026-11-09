public class ActiveBuff
{
    public Buff Definition = null!;

    /// <summary>Was a turn count (int) in the source; real seconds here — see UnitModel.BuffDurationsStep.</summary>
    public float RemainingDurationSeconds;
    public int CurrentStacks;
    public float Power;

    /// <summary>Self = this unit applied the buff to itself; Other = an opponent applied it.</summary>
    public EffectTarget Applier;

    /// <summary>
    /// Not present in the source (which fires OnTick exactly once per Step call = one turn). Accumulates
    /// real elapsed seconds so OnTick fires once per Definition.TickIntervalSeconds regardless of how
    /// small or large each Step(deltaSeconds) call is — see FighterModel.Step.
    /// </summary>
    public float TimeSinceLastTickSeconds;

    /// <summary>
    /// This buff's OnTick trigger effects, resolved ONCE — at the moment the buff was applied (or last
    /// refreshed), against whoever's stats matter at that moment — and cached here so every later tick
    /// just reapplies the same resolved numbers unchanged, instead of re-resolving StatValue live against
    /// a "current caster" the way the turn-based source (and FighterModel.Step, its faithful real-time
    /// port) does. That live-lookup model fit a turn-based 1v1 duel where "the opponent" is always
    /// reachable; it doesn't fit an open-world MMO, where a DoT's original caster might disconnect, move
    /// away, or die long before a later tick actually fires. So a DoT's damage is snapshotted against its
    /// caster's power AT CAST TIME instead — the same category of deliberate real-time-integration
    /// addition <see cref="TimeSinceLastTickSeconds"/> above already is, and the same way <c>Power</c>
    /// already gets snapshotted at apply time (see UnitModel's own <c>ApplyBuff</c>: <c>Power =
    /// effect.Power.Base * power</c>). Null for a buff with no OnTick trigger, or before whoever applies
    /// the buff has populated it (see SkillsController.ApplyResolvedEffect's BuffEffect branch, the only
    /// place this gets populated today). See UnitModel.FireDueTicks for the code that reads this back.
    /// </summary>
    public List<Effect>? CachedTickEffects;

    /// <summary>
    /// Opaque reference to whoever applied this buff (the "caster") — untyped as <c>object</c>, not
    /// <c>IActor</c>, because shared/BattleSystem has no dependency on Gameplay's actor types (server
    /// depends on shared, never the other way around). Populated alongside <see cref="CachedTickEffects"/>
    /// by SkillsController.ApplyResolvedEffect, and read back (cast to <c>IActor</c>) only by
    /// BuffTickController, purely so a tick's damage can be attributed to a live attacker for
    /// CombatController.ApplyDamage/the ActorDamaged event — the same "Attacker may be null if it's no
    /// longer live" tolerance every other combat path already has (see ActorDamaged's own doc comment) if
    /// the caster has since disconnected/died. Never read or interpreted by anything in
    /// shared/BattleSystem itself.
    /// </summary>
    public object? Caster;
}
