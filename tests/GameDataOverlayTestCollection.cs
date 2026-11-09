using Xunit;

/// <summary>
/// Every class that mutates the process-wide static GameData through <see cref="QuestDataOverlay"/>/<see cref="TriggerDataOverlay"/>, or swaps the clock
/// <see cref="WallClock.UtcNow"/>. Two such classes in parallel collide: both overlays are re-applied on every <see cref="TestServices.Build"/>, so the same
/// synthetic quest id (9871 in CraftingTests vs PlayerServiceQuestPersistenceTests' 9870 + 1) defined by two classes is a duplicate row in the one table,
/// and a fake clock would skew a neighbour's day rule. Non-parallel collections run one after another and after all the parallel ones, so these classes
/// never overlap each other or any plain test (the classes already in "MapData tests" are serialized the same way, so the two collections never overlap either).
/// </summary>
[CollectionDefinition("GameData overlay tests", DisableParallelization = true)]
public class GameDataOverlayTestCollection { }
