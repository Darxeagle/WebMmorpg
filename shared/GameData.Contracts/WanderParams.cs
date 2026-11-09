/// <summary>
/// An NPC's wander tuning — presence of this object on <see cref="NpcParams.Wander"/> (null vs. non-null)
/// is itself the "can this NPC wander" flag (see <see cref="NpcParams.CanWander"/>); there's no separate
/// enable bool to keep in sync with it. Authoring any one field (typically just <see cref="Radius"/>) is
/// enough to turn wandering on.
/// </summary>
public record WanderParams(int Radius = 0, long PauseMinMs = 0, long PauseMaxMs = 0);
