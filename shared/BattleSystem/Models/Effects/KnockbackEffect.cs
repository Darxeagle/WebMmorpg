/// <summary>
/// Shoves the resolved unit away from a source point by <see cref="Distance"/> — same "bypasses
/// <see cref="UnitModel.ApplyEffectSingle"/> entirely, only <see cref="EffectsController"/> knows how to
/// apply it" treatment <see cref="TeleportEffect"/> gets, for the same reason (Position isn't an engine
/// concept). The push's source point is contextual, not authored: away from the caster for a single-target
/// cast, away from the AoE's own center when this fires as part of an area effect — see
/// <see cref="EffectsController.ApplyResolvedEffect"/>'s <c>aimPoint</c> parameter, which carries exactly
/// that context down from whichever <see cref="SkillsController"/> cast shape resolved this effect.
/// </summary>
public class KnockbackEffect : Effect
{
    public StatValue Distance;

    /// <summary>
    /// Flight speed in world units per second; 0 (the default) keeps the old instant shove. Above 0 the shove is a
    /// timed hard control: the target is stunned (<see cref="StatusEffectKind.Stun"/>) for Distance / Speed seconds
    /// and travels the distance at this speed (see <c>MovementController.KnockbackTimed</c>).
    /// </summary>
    public StatValue Speed = new StatValue(0);
}
