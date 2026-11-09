/// <summary>Static definition of a gatherable world object (e.g. a tree) — mirrors <see cref="NpcTemplate"/>'s role for monsters. Authored in the "WebrpgConfig" Google Sheet's ResourceNodes tab, synced to <c>Data/config/resourcenodes.json</c> by the GameDataSync tool. <see cref="ZoneName"/>/<see cref="Population"/> are consumed by <c>ResourceNodeController.SpawnFlavorNodes</c> — the sole placement path for a template (mirrors <see cref="PoiSpawnerTemplate"/>'s <c>ZoneName</c>/<c>Population</c> pair for <c>PoiSpawnerKind.Scatter</c>); a template left blank/0 (the default) is never placed on its own.
/// <paramref name="Image"/>/<paramref name="ImageLink"/>/<paramref name="BlobLink"/>/<paramref name="RingLink"/>
/// are the same art token pipeline NpcTemplate uses (see the art pipeline scripts under <c>art/</c> and
/// NpcTemplate's own doc comment for the full explanation) — sprite/outline/selection layers respectively,
/// null until that node's art is generated, authored as Drive-hosted links in the Sheet's own Image/
/// ImageLink/BlobLink/RingLink columns (sitting right after Name, same position as Npcs' layout) and
/// rewritten by GameDataSync to local <c>/art-cache/&lt;fileId&gt;.png</c> paths the same way. The Sheet's
/// own Image column always holds an <c>=IMAGE(&lt;ImageLink cell&gt;)</c> formula so the thumbnail renders
/// inline — same convention as Npcs' Image column.
/// <paramref name="Size"/> is the same "art pipeline target sprite height, also doubles as the client's
/// click-hit radius" field <see cref="NpcParams.Size"/> is — see that field's own doc comment — trailing as
/// the Sheet's own last column (after Population) since it has no Npcs-side column to sit next to. 0
/// (unauthored) falls back to 72, see <see cref="EffectiveSize"/>.</summary>
public record ResourceNodeTemplate(int TemplateId, string Name, long GatherMs, long RespawnMs,
    int YieldItemTemplateId, int YieldMinCount = 1, int YieldMaxCount = 1,
    string LocationMapId = GameMaps.Default, string ZoneName = null, int Population = 0,
    string Image = null, string ImageLink = null, string BlobLink = null, string RingLink = null,
    int Size = 0)
{
    public int EffectiveSize => Size > 0 ? Size : 72;
}
