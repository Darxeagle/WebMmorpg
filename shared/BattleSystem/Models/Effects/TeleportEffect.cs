/// <summary>
/// Instantly displaces the resolved unit toward an aim point, capped at <see cref="MaxDistance"/> — the
/// engine's own vocabulary for what <c>blink</c> used to be entirely SkillsController-level orchestration
/// for (see <see cref="EffectsController"/>'s own doc comment on why this and <see cref="KnockbackEffect"/>
/// are the two Effect types that bypass <see cref="UnitModel.ApplyEffectSingle"/> — Position isn't
/// something <see cref="UnitModel"/>/the engine has any concept of, only <see cref="EffectsController"/>
/// (server-side, holds a <c>MovementController</c>) knows how to actually apply one of these). The aim
/// point itself is never authored here — it's supplied by the caller at apply time (a ground click, or the
/// resolved target's position), the same way every other Effect's *target* is picked by
/// <see cref="Effect.Target"/> rather than baked into the effect's own data.
/// </summary>
public class TeleportEffect : Effect
{
    public StatValue MaxDistance;
}
