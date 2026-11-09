/// <summary>
/// The game's one playable map. Single source of truth for every C# default that has to name it: the
/// <see cref="NpcTemplate"/> / <see cref="ResourceNodeTemplate"/> <c>LocationMapId</c> defaults, GameDataSync's blank
/// Location column and the server's <c>WorldConfig.DefaultMap</c>. (The Godot client keeps its own literal in
/// clientGodot/src/app/session.gd; different language, keep it in step by hand.)
/// </summary>
public static class GameMaps
{
    public const string Default = "dion_world";
}
