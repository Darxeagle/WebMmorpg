using Xunit;

/// <summary>
/// Every test class below writes its own map file into the shared <c>%TEMP%\webrpg_test_maps\</c>
/// directory and then calls <see cref="MapData.Load"/>, which scans that whole directory tree — run in
/// parallel (xUnit's default), one test's constructor can be mid-write to its new file while another's
/// concurrently-running constructor is scanning the directory and tries to open it, throwing a sharing
/// violation. Putting them in one non-parallelized collection serializes just these against each other;
/// everything else still runs in parallel as usual.
/// </summary>
[CollectionDefinition("MapData tests", DisableParallelization = true)]
public class MapDataTestCollection { }
