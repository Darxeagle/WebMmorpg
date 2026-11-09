/// <summary>
/// Tunable world settings, injected the same way <see cref="CombatConfig"/> is. The game has exactly one playable map
/// (<see cref="DefaultMap"/>); <see cref="DefaultMapId"/> is where a new character starts and where a persisted character
/// whose saved map is any other map is put back on login (see <c>PlayerService</c>), so nobody is stranded on a map
/// with no way out. Other maps under shared/maps stay loaded for dev tools but are not reachable in play.
/// </summary>
public class WorldConfig
{
    /// <summary>The one playable map. Static code that has no <see cref="WorldConfig"/> instance (an entity default, a packet fallback) uses this constant.</summary>
    public const string DefaultMap = GameMaps.Default;

    public string DefaultMapId { get; init; } = DefaultMap;
}
