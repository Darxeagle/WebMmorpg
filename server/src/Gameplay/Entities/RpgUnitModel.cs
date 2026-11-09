/// <summary>
/// The live-game counterpart to the ported engine's plain <see cref="UnitModel"/> — redirects
/// <see cref="CurrentHp"/>/<see cref="MaxHp"/> straight at the owning actor's real
/// <see cref="HealthState"/> instead of keeping its own snapshot, so there is nothing to desync and
/// nothing to <see cref="UnitModel.SyncHp"/> before a read: whoever last wrote <see cref="HealthState.Hp"/>
/// (a skill/attack via <see cref="EffectsController"/>, or any other system — potions, quest rewards —
/// that still writes it directly) is immediately what <c>Battle.CurrentHp</c> sees, with no explicit
/// sync step anywhere. <see cref="UnitModel"/>'s own constructor never touches these through their
/// virtual accessors (see its own doc comment on why), so binding <see cref="_health"/> here in this
/// constructor, after <c>base(baseStats)</c> has already run, is safe — nothing upstream reads
/// <see cref="CurrentHp"/>/<see cref="MaxHp"/> before that assignment happens.
/// </summary>
public class RpgUnitModel : UnitModel
{
    private readonly HealthState _health;

    public override float CurrentHp
    {
        get => _health.Hp;
        protected set => _health.Hp = (int)MathF.Round(value);
    }

    public override float MaxHp => _health.MaxHp;

    public RpgUnitModel(Stats baseStats, HealthState health) : base(baseStats)
    {
        _health = health;
    }
}
