using System;
using System.Collections.Generic;

public abstract class ActorBase : IActor
{
    /// <summary>0 means "not yet assigned" — <see cref="EntityRegistry.AddNpc"/> allocates a negative id for any NPC still at this default. Players always arrive with it already set to their characterId (positive), so the two spaces never collide.</summary>
    public int Id { get; set; }
    public EntityType Type { get; init; }
    public MovementState Movement { get; set; } = new MovementState();
    public HealthState Health { get; set; } = new HealthState();

    /// <summary>Mana/MP — see <see cref="IActor.Mana"/>. Default-constructed here (Mp=0, MaxMp=0) same as <see cref="Battle"/>; <see cref="PlayerService.LoadAsync"/> replaces it with a real Mp/MaxMp, the same place <see cref="Health"/> itself gets its real values. NPCs are left at the default — <see cref="NpcController.CreateNpc"/> never touches it, they never cast skills.</summary>
    public ManaState Mana { get; set; } = new ManaState();

    /// <summary>
    /// Combat sub-model from the ported BattleSystem engine (shared/BattleSystem) — stats/buffs, and HP
    /// via a live <see cref="RpgUnitModel"/> redirect onto this same actor's <see cref="Health"/> (see
    /// that class's own doc comment) — <see cref="Health"/> stays the actual source of truth, but there's
    /// no snapshot to desync anymore: <c>Battle.CurrentHp</c> always reads/writes <see cref="Health"/>.Hp
    /// directly. Bound in this class's constructor, not a field initializer (a field initializer can't
    /// reference another instance field/property — CS0236), to this actor's own (already-initialized by
    /// then) <see cref="Health"/>. Default-constructed with empty stats — PlayerService.LoadAsync/
    /// NpcController.CreateNpc replace this with one built from the actor's real stats, the same place
    /// <see cref="Health"/> itself gets its real Hp/MaxHp values (both replace <see cref="Health"/> too,
    /// with the SAME new instance this new Battle is bound to — see their own call sites).
    /// </summary>
    public UnitModel Battle { get; set; }

    protected ActorBase()
    {
        Battle = new RpgUnitModel(new Stats(), Health);
    }

    public bool Destroyed { get; set; }
    public double MovementSpeed { get; init; }
    public string MapId { get; set; }

    /// <summary>Live interpolated world position, derived from <see cref="Movement"/> — never stored separately so it can't go stale.</summary>
    public Position Position
    {
        get => MovementMath.Interpolate(Movement, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        set => Movement.Pos = value;
    }
}
