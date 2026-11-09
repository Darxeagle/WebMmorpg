/// <summary>
/// An NPC's aggro tuning — presence of this object on <see cref="NpcParams.Aggro"/> (null vs. non-null) is
/// itself the "can this NPC aggro" flag (see <see cref="NpcParams.CanAggro"/>), same convention as
/// <see cref="WanderParams"/>.
/// </summary>
public record AggroParams(int Radius = 0, long ScanMs = 500);
