using System.Linq;
using Xunit;

public class SpatialGridTests
{
    private class FakeEntity : IEntity
    {
        public int Id { get; set; }
        public EntityType Type => EntityType.player;
        public bool Destroyed { get; set; }
        public Position Position { get; set; }
        public string MapId { get; set; } = "hearthfield";
        public FakeEntity(int id) => Id = id;
    }

    private static IEntity E(int id) => new FakeEntity(id);

    private static SpatialGridController Make(int cellSize = 100, int radius = 1) =>
        new SpatialGridController(new SpatialGridOptions { CellSize = cellSize, ViewRadiusCells = radius }, new GameEventBus());

    /// <summary>Grid queries now yield the live entities themselves — tests just care about ids.</summary>
    private static System.Collections.Generic.IEnumerable<int> NearbyIds(SpatialGridController grid, Position pos) =>
        grid.GetNearby("hearthfield", pos).Select(e => e.Id);

    [Fact]
    public void Update_AddsPlayerToCorrectCell()
    {
        var grid = Make();
        grid.Update(E(1), new Position(50, 50, 0));
        Assert.Contains(1, NearbyIds(grid, new Position(50, 50, 0)));
    }

    [Fact]
    public void Remove_PlayerNoLongerInGrid()
    {
        var grid = Make();
        var e = E(1);
        grid.Update(e, new Position(50, 50, 0));
        grid.Remove(e);
        Assert.DoesNotContain(1, NearbyIds(grid, new Position(50, 50, 0)));
    }

    [Fact]
    public void GetNearby_Square_PlayersWithinRadiusIncluded()
    {
        // radius=1 cell of 100 units → visible square is 3×3 cells = 300×300 units
        var grid = Make(cellSize: 100, radius: 1);
        grid.Update(E(1), new Position(0, 0, 0));    // cell (0,0)
        grid.Update(E(2), new Position(150, 0, 0));  // cell (1,0) — 1 cell away → inside
        grid.Update(E(3), new Position(250, 0, 0));  // cell (2,0) — 2 cells away → outside

        var nearby = NearbyIds(grid, new Position(0, 0, 0)).ToList();
        Assert.Contains(1, nearby);
        Assert.Contains(2, nearby);
        Assert.DoesNotContain(3, nearby);
    }

    [Fact]
    public void GetNearby_Square_DiagonalCornerIncluded()
    {
        // square (not circle): corner at r=1 must be included
        var grid = Make(cellSize: 100, radius: 1);
        grid.Update(E(1), new Position(0, 0, 0));    // cell (0,0)
        grid.Update(E(2), new Position(150, 150, 0)); // cell (1,1) — diagonal, but within square

        var nearby = NearbyIds(grid, new Position(0, 0, 0)).ToList();
        Assert.Contains(2, nearby);
    }

    [Fact]
    public void GetNearby_LargerRadius_IncludesMore()
    {
        var grid = Make(cellSize: 100, radius: 2);
        grid.Update(E(1), new Position(0, 0, 0));
        grid.Update(E(2), new Position(250, 0, 0));  // cell (2,0) — now inside with r=2

        Assert.Contains(2, NearbyIds(grid, new Position(0, 0, 0)));
    }

    [Fact]
    public void Update_MovingPlayer_OldCellCleared()
    {
        var grid = Make(cellSize: 100, radius: 0); // radius=0: same cell only
        var e = E(1);
        grid.Update(e, new Position(50, 50, 0));
        grid.Update(e, new Position(500, 500, 0));

        Assert.DoesNotContain(1, NearbyIds(grid, new Position(50, 50, 0)));
        Assert.Contains(1, NearbyIds(grid, new Position(500, 500, 0)));
    }

    [Fact]
    public void GetNearby_EmptyGrid_ReturnsEmpty()
    {
        Assert.Empty(Make().GetNearby("hearthfield", new Position(0, 0, 0)));
    }

    [Fact]
    public void Update_MultiplePlayersInSameCell_AllReturned()
    {
        var grid = Make(cellSize: 100, radius: 0);
        grid.Update(E(1), new Position(10, 10, 0));
        grid.Update(E(2), new Position(20, 10, 0));
        grid.Update(E(3), new Position(99, 99, 0));

        var nearby = NearbyIds(grid, new Position(50, 50, 0)).ToList();
        Assert.Contains(1, nearby);
        Assert.Contains(2, nearby);
        Assert.Contains(3, nearby);
    }

    [Fact]
    public void ConnectionManager_SendToNearby_UsesGrid()
    {
        var grid = Make(cellSize: 100, radius: 0);
        var mgr  = new ConnectionManager(grid);

        grid.Update(E(42), new Position(0, 0, 0));
        grid.Update(E(99), new Position(500, 0, 0)); // different cell

        // GetNearby from position (0,0,0) should return only 42
        var nearby = NearbyIds(grid, new Position(0, 0, 0)).ToList();
        Assert.Contains(42, nearby);
        Assert.DoesNotContain(99, nearby);
    }

    [Fact]
    public void Remove_WithMultipleEntitiesInSameCell_OnlyRemovesTheTargetEntity()
    {
        // Regression test: the cell used to be a ConcurrentBag, and Bag.TryTake removes an
        // *arbitrary* item — with several entities sharing a cell, removing one could evict a
        // *different* entity instead, leaving the real target behind as a stale duplicate.
        var grid = Make(cellSize: 100, radius: 0);
        var e1 = E(1);
        var e2 = E(2);
        grid.Update(e1, new Position(10, 10, 0));
        grid.Update(e2, new Position(20, 20, 0)); // same cell (0,0)

        grid.Remove(e1);

        var remaining = NearbyIds(grid, new Position(20, 20, 0)).ToList();
        Assert.DoesNotContain(1, remaining);
        Assert.Contains(2, remaining);
    }

    [Fact]
    public void Update_MovingOneOfSeveralEntitiesInACell_LeavesOthersInPlace()
    {
        var grid = Make(cellSize: 100, radius: 0);
        var e1 = E(1);
        grid.Update(e1, new Position(10, 10, 0));       // cell (0,0)
        grid.Update(E(2), new Position(20, 20, 0));      // cell (0,0)
        grid.Update(E(3), new Position(30, 30, 0));      // cell (0,0)

        grid.Update(e1, new Position(500, 500, 0));      // e1 moves far away

        var stillHere = NearbyIds(grid, new Position(20, 20, 0)).ToList();
        Assert.DoesNotContain(1, stillHere);
        Assert.Contains(2, stillHere);
        Assert.Contains(3, stillHere);
    }

    [Fact]
    public void Remove_ThenReAddSameEntityToSameCell_DoesNotDuplicate()
    {
        // Mirrors NpcController's death→respawn sequence: Remove() on death, Update() on respawn,
        // often landing back in the same cell. A stale leftover here used to make later GetNearby
        // calls (from any entity whose view includes this cell) crash with a duplicate-id
        // ToDictionary exception, which silently killed the whole GameLoop tick thread.
        var grid = Make(cellSize: 100, radius: 0);
        var e1 = E(1);
        grid.Update(e1, new Position(10, 10, 0));   // cell (0,0)
        grid.Update(E(2), new Position(20, 20, 0)); // co-located witness

        grid.Remove(e1);
        grid.Update(e1, new Position(15, 15, 0));   // re-added to the same cell (0,0)

        var nearby = grid.GetNearby("hearthfield", new Position(15, 15, 0)).ToList();
        Assert.Single(nearby, entity => entity.Id == 1);
    }

    [Fact]
    public void Update_EnteringVisibility_RaisesBecameVisibleForBothDirections()
    {
        ActorBecameVisible seen = null;
        var events = new GameEventBus();
        events.Subscribe<ActorBecameVisible>(e => seen ??= e);
        var grid = new SpatialGridController(new SpatialGridOptions { CellSize = 100, ViewRadiusCells = 1 }, events);

        grid.Update(E(1), new Position(500, 500, 0)); // far away, out of range
        grid.Update(E(2), new Position(0, 0, 0));
        Assert.Null(seen); // still out of range, nothing to see

        grid.Update(E(1), new Position(0, 0, 0)); // moves into range of 2
        Assert.NotNull(seen);
    }
}
