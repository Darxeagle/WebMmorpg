using NetTopologySuite.Geometries;
using NetTopologySuite.Index.Strtree;
using NetTopologySuite.Triangulate.Polygon;
using Tri = NetTopologySuite.Triangulate.Tri.Tri;

/// <summary>
/// Polygon-based navmesh for one map, built once from its walkable area (holes already carved out for
/// obstacles — see <see cref="MapData"/>). <see cref="ConstrainedDelaunayTriangulator"/> triangulates
/// that area (respecting holes) and hands back each triangle with its up-to-3 neighbors already wired
/// (<c>Tri.GetAdjacent</c>), so there's no hand-rolled adjacency graph to build or maintain.
/// <see cref="FindPath"/> runs A* over that triangle graph — using the BCL's own
/// <see cref="PriorityQueue{TElement,TPriority}"/> binary heap rather than a hand-rolled one — to find
/// a corridor of triangles, then "string-pulls" the tautest path through that corridor (the Simple
/// Stupid Funnel Algorithm, as used by Recast/Detour) so the result hugs obstacle corners instead of
/// zig-zagging through triangle centroids. A*'s own edge costs are measured between portal midpoints
/// (see <see cref="AStar"/>), not triangle centroids, since the funneled path actually threads through
/// portals — on thin/irregular Delaunay triangles a centroid can sit well off that line and steer the
/// corridor search toward a longer-than-necessary route.
/// </summary>
public class NavMesh
{
    // NTS's own edge convention: edge i of a triangle connects vertex i and vertex (i+1)%3 (confirmed
    // empirically — GetAdjacent(i)'s shared boundary is exactly that pair, with vertex (i+2)%3 being the
    // "opposite" vertex not on the shared edge). Every triangle from one triangulation call shares the
    // same winding order, so picking a fixed (a, b) = (vertex (i+1)%3, vertex i) order for a portal is
    // consistent for every portal along a corridor — which is all the funnel algorithm needs for its
    // left/right sides to stay coherent from start to goal.
    private readonly IList<Tri> _tris;
    private readonly Dictionary<Tri, int> _triIndex = new(ReferenceEqualityComparer.Instance);
    private readonly STRtree<int> _index = new();

    public NavMesh(Geometry walkable)
    {
        _tris = new ConstrainedDelaunayTriangulator(walkable).GetTriangles();

        for (var i = 0; i < _tris.Count; i++)
        {
            var t = _tris[i];
            _triIndex[t] = i;
            _index.Insert(Envelope(t), i);
        }
        _index.Build();
    }

    /// <summary>
    /// Shortest walkable route from <paramref name="start"/> to <paramref name="dest"/> as a sequence of
    /// waypoints (a straight two-point line if both share a triangle), or null if there's no route —
    /// either point is nowhere near this navmesh, or they sit on disjoint, unconnected walkable islands.
    /// </summary>
    public List<Position>? FindPath(Position start, Position dest)
    {
        if (_tris.Count == 0) return null;

        var startTri = Locate(start.X, start.Y);
        var destTri = Locate(dest.X, dest.Y);
        if (startTri < 0 || destTri < 0) return null;

        if (startTri == destTri)
            return new List<Position> { start, dest };

        var trisPath = AStar(new Coordinate(start.X, start.Y), startTri, destTri, new Coordinate(dest.X, dest.Y));
        if (trisPath == null) return null;

        return Funnel(start, dest, trisPath);
    }

    /// <summary>Index of the triangle containing (x, y), or the nearest one if it lands just outside every triangle (e.g. rounding onto a shared edge, or a request just past the mesh boundary) — never null unless the mesh itself is empty.</summary>
    private int Locate(double x, double y)
    {
        var p = new Coordinate(x, y);
        var env = new Envelope(x, x, y, y);
        foreach (var idx in _index.Query(env))
            if (Contains(_tris[idx], p)) return idx;

        var best = -1;
        var bestDist = double.MaxValue;
        for (var i = 0; i < _tris.Count; i++)
        {
            var d = DistanceToTriangle(_tris[i], p);
            if (d < bestDist) { bestDist = d; best = i; }
        }
        return best;
    }

    private List<int>? AStar(Coordinate start, int startTri, int destTri, Coordinate goal)
    {
        var count = _tris.Count;
        var gScore = new double[count];
        Array.Fill(gScore, double.PositiveInfinity);
        var cameFrom = new int[count];
        Array.Fill(cameFrom, -1);
        var closed = new bool[count];
        // Where the corridor actually crosses into each triangle — a point on the portal shared with
        // cameFrom[i] (see ProjectOntoPortal), or the true start point for startTri. Costing/heuristic
        // off this point (rather than a triangle centroid or a fixed portal midpoint) tracks the line
        // the funnel will actually walk far more closely: a plain midpoint doesn't know which way the
        // corridor should be heading, so on a long crossing (e.g. from outside a walled area, well past
        // one gate, to a point deep inside) its cost sum can end up cheaper through a farther gate whose
        // triangles just happen to chain together more "conveniently" for a naive midpoint-to-midpoint
        // tally — even though the funneled path through it is markedly longer than through the near gate.
        var entryPoint = new Coordinate[count];

        var open = new PriorityQueue<int, double>();
        gScore[startTri] = 0;
        entryPoint[startTri] = start;
        open.Enqueue(startTri, Distance(start, goal));

        while (open.TryDequeue(out var current, out _))
        {
            if (current == destTri)
            {
                var path = new List<int> { current };
                while (cameFrom[current] != -1)
                {
                    current = cameFrom[current];
                    path.Add(current);
                }
                path.Reverse();
                return path;
            }

            // A triangle can be enqueued multiple times with different priorities as gScore improves;
            // the first (cheapest) dequeue settles it, later stale entries are just skipped.
            if (closed[current]) continue;
            closed[current] = true;

            var tri = _tris[current];
            for (var edge = 0; edge < 3; edge++)
            {
                var neighbor = tri.GetAdjacent(edge);
                if (neighbor == null) continue;
                var neighborIdx = _triIndex[neighbor];
                if (closed[neighborIdx]) continue;

                var portalA = tri.GetCoordinate(edge);
                var portalB = tri.GetCoordinate((edge + 1) % 3);
                var crossing = ProjectOntoPortal(entryPoint[current], goal, portalA, portalB);
                var tentativeG = gScore[current] + Distance(entryPoint[current], crossing);
                if (tentativeG < gScore[neighborIdx])
                {
                    gScore[neighborIdx] = tentativeG;
                    cameFrom[neighborIdx] = current;
                    entryPoint[neighborIdx] = crossing;
                    open.Enqueue(neighborIdx, tentativeG + Distance(crossing, goal));
                }
            }
        }

        return null; // open set exhausted without reaching destTri — disjoint walkable islands
    }

    /// <summary>
    /// Where the straight line from <paramref name="from"/> toward <paramref name="goal"/> crosses the
    /// portal <paramref name="a"/>-<paramref name="b"/>, clamped to the portal itself if that line would
    /// cross outside it (the corridor has to bend around the portal's edge instead). Falls back to the
    /// midpoint on the rare case the line runs exactly parallel to the portal.
    /// </summary>
    private static Coordinate ProjectOntoPortal(Coordinate from, Coordinate goal, Coordinate a, Coordinate b)
    {
        var d1X = goal.X - from.X;
        var d1Y = goal.Y - from.Y;
        var d2X = b.X - a.X;
        var d2Y = b.Y - a.Y;
        var denom = d1X * d2Y - d1Y * d2X;
        if (Math.Abs(denom) < 1e-9)
            return new Coordinate((a.X + b.X) / 2.0, (a.Y + b.Y) / 2.0);

        var s = ((a.X - from.X) * d1Y - (a.Y - from.Y) * d1X) / denom;
        s = Math.Clamp(s, 0.0, 1.0);
        return new Coordinate(a.X + s * d2X, a.Y + s * d2Y);
    }

    /// <summary>
    /// Simple Stupid Funnel Algorithm: walks the portal (shared-edge) sequence between consecutive
    /// triangles in <paramref name="trisPath"/>, tightening a "funnel" from <paramref name="start"/> down
    /// to <paramref name="dest"/> and emitting a corner every time the funnel would otherwise cross a
    /// portal edge. Produces the shortest possible path that stays within the triangle corridor.
    /// </summary>
    private List<Position> Funnel(Position start, Position dest, List<int> trisPath)
    {
        var startC = new Coordinate(start.X, start.Y);
        var destC = new Coordinate(dest.X, dest.Y);

        var portalLeft = new List<Coordinate> { startC };
        var portalRight = new List<Coordinate> { startC };
        for (var i = 0; i < trisPath.Count - 1; i++)
        {
            var tri = _tris[trisPath[i]];
            var next = _tris[trisPath[i + 1]];
            var edge = -1;
            for (var e = 0; e < 3; e++)
            {
                if (ReferenceEquals(tri.GetAdjacent(e), next)) { edge = e; break; }
            }
            // Guaranteed to exist — trisPath came from AStar, which only ever steps across real
            // GetAdjacent links, so consecutive triangles always share exactly this edge.
            portalLeft.Add(tri.GetCoordinate((edge + 1) % 3));
            portalRight.Add(tri.GetCoordinate(edge));
        }
        portalLeft.Add(destC);
        portalRight.Add(destC);

        var path = new List<Coordinate> { startC };
        var apex = startC;
        var left = portalLeft[0];
        var right = portalRight[0];
        var apexIdx = 0;
        var leftIdx = 0;
        var rightIdx = 0;

        for (var i = 1; i < portalLeft.Count; i++)
        {
            var newLeft = portalLeft[i];
            var newRight = portalRight[i];

            if (TriArea2(apex, right, newRight) <= 0.0)
            {
                if (apex.Equals2D(right) || TriArea2(apex, left, newRight) > 0.0)
                {
                    right = newRight;
                    rightIdx = i;
                }
                else
                {
                    path.Add(left);
                    apex = left; apexIdx = leftIdx;
                    left = apex; right = apex; leftIdx = apexIdx; rightIdx = apexIdx;
                    i = apexIdx;
                    continue;
                }
            }

            if (TriArea2(apex, left, newLeft) >= 0.0)
            {
                if (apex.Equals2D(left) || TriArea2(apex, right, newLeft) < 0.0)
                {
                    left = newLeft;
                    leftIdx = i;
                }
                else
                {
                    path.Add(right);
                    apex = right; apexIdx = rightIdx;
                    left = apex; right = apex; leftIdx = apexIdx; rightIdx = apexIdx;
                    i = apexIdx;
                    continue;
                }
            }
        }
        path.Add(destC);

        var result = new List<Position>(path.Count);
        foreach (var c in path)
        {
            var pos = new Position((int)Math.Round(c.X), (int)Math.Round(c.Y), start.Z);
            // The funnel can settle on the same corner twice in a row (e.g. when the goal itself is the
            // final apex) — collapse those so callers never see a zero-length movement leg.
            if (result.Count == 0 || result[^1] != pos)
                result.Add(pos);
        }
        result[^1] = dest; // preserve the caller's exact destination (Z included) rather than its rounded 2D copy
        return result;
    }

    private static Envelope Envelope(Tri t)
    {
        var env = new Envelope(t.GetCoordinate(0));
        env.ExpandToInclude(t.GetCoordinate(1));
        env.ExpandToInclude(t.GetCoordinate(2));
        return env;
    }

    private static bool Contains(Tri t, Coordinate p)
    {
        var a = t.GetCoordinate(0);
        var b = t.GetCoordinate(1);
        var c = t.GetCoordinate(2);
        var d1 = Sign(p, a, b);
        var d2 = Sign(p, b, c);
        var d3 = Sign(p, c, a);
        var hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
        var hasPos = d1 > 0 || d2 > 0 || d3 > 0;
        return !(hasNeg && hasPos);
    }

    private static double Sign(Coordinate p1, Coordinate p2, Coordinate p3) =>
        (p1.X - p3.X) * (p2.Y - p3.Y) - (p2.X - p3.X) * (p1.Y - p3.Y);

    private static double DistanceToTriangle(Tri t, Coordinate p) => Math.Min(
        DistanceToSegment(p, t.GetCoordinate(0), t.GetCoordinate(1)),
        Math.Min(
            DistanceToSegment(p, t.GetCoordinate(1), t.GetCoordinate(2)),
            DistanceToSegment(p, t.GetCoordinate(2), t.GetCoordinate(0))));

    private static double DistanceToSegment(Coordinate p, Coordinate a, Coordinate b)
    {
        var dx = b.X - a.X;
        var dy = b.Y - a.Y;
        var lenSq = dx * dx + dy * dy;
        var t = lenSq <= 1e-9 ? 0.0 : Math.Clamp(((p.X - a.X) * dx + (p.Y - a.Y) * dy) / lenSq, 0.0, 1.0);
        var ex = p.X - (a.X + t * dx);
        var ey = p.Y - (a.Y + t * dy);
        return Math.Sqrt(ex * ex + ey * ey);
    }

    private static double TriArea2(Coordinate a, Coordinate b, Coordinate c) =>
        (b.X - a.X) * (c.Y - a.Y) - (c.X - a.X) * (b.Y - a.Y);

    private static double Distance(Coordinate a, Coordinate b)
    {
        var dx = a.X - b.X;
        var dy = a.Y - b.Y;
        return Math.Sqrt(dx * dx + dy * dy);
    }
}
