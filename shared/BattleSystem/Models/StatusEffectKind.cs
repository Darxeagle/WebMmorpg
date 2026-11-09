/// <summary>
/// Tags a <see cref="Buff"/> as one of a small set of engine-recognized status effects, queryable via
/// <see cref="UnitModel.HasStatusEffect"/>/<see cref="UnitModel.GetStatusEffectPower"/> — the "checks
/// higher up in the system" surface other controllers (movement, AI) read instead of a bespoke
/// per-actor dictionary. Root/Fear/Charging are boolean (existence is the whole signal); Slow is a
/// magnitude effect (its buff's own Power carries the percent). Adding a new kind (e.g. Stun) is just
/// a new member here plus whichever controller reads it — no interface/base-class edit needed.
/// </summary>
public enum StatusEffectKind
{
    /// <summary>Movement is refused outright. The target can still fight back, unlike a full stun.</summary>
    Root,
    /// <summary>Movement isn't refused, just redirected away from whatever position it was inflicted from, decided once at the moment of application. Attacking is untouched either way.</summary>
    Fear,
    /// <summary>Movement is refused outright, same as <see cref="Root"/>, but self-inflicted by the actor's own scripted movement (a dash) rather than something an enemy did to it.</summary>
    Charging,
    /// <summary>Movement is allowed but slower — the tagged buff's own Power is the percent modifier (e.g. -30 = 30% slower). Never claims movement control.</summary>
    Slow,
    /// <summary>Hard control: the holder cannot move on its own, attack or cast for the duration (a knockback's flight, which the movement engine itself carries it through). Claims movement control like <see cref="Root"/> but, unlike it, also stops fighting back.</summary>
    Stun,
}
