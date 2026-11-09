using System;
using System.IO;

/// <summary>
/// Shared helpers for tests that run against the REAL compiled map instead of a synthetic one: find the repo root and load
/// <c>shared/maps/&lt;mapId&gt;/&lt;mapId&gt;.server.geojson</c> into <see cref="MapData"/> through a private temp root.
/// </summary>
public static class TestMaps
{
    /// <summary>The repo root, found by walking up from the test binaries until a folder holds both shared/maps and tools/LocationSync.</summary>
    public static string RepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !(Directory.Exists(Path.Combine(dir.FullName, "shared", "maps")) && Directory.Exists(Path.Combine(dir.FullName, "tools", "LocationSync"))))
            dir = dir.Parent;
        return dir?.FullName ?? throw new DirectoryNotFoundException("repo root not found above " + AppContext.BaseDirectory);
    }

    /// <summary>
    /// Copies the real <paramref name="mapId"/> geometry into its own private temp root (<paramref name="tempRootName"/>, one per test
    /// class) and <see cref="MapData.Load"/>s that root. MapData.Load scans a whole tree, so a class must not share a root with another
    /// class that loads a map; callers are in the "MapData tests" collection, which serializes the static reload.
    /// </summary>
    public static void LoadRealMap(string mapId, string tempRootName)
    {
        var source = Path.Combine(RepoRoot(), "shared", "maps", mapId, $"{mapId}.server.geojson");
        var root = Path.Combine(Path.GetTempPath(), tempRootName);
        if (Directory.Exists(root)) Directory.Delete(root, recursive: true); // drop anything an earlier run left here
        var dir = Path.Combine(root, mapId);
        Directory.CreateDirectory(dir);
        File.Copy(source, Path.Combine(dir, $"{mapId}.server.geojson"), overwrite: true);
        MapData.Load(root);
    }
}
