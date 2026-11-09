/// <summary>
/// How an NPC is drawn from an animated sprite set (one row of frames made by the art pipeline, <c>shared/sprites/&lt;id&gt;/set.json</c>):
/// <see cref="Set"/> names the source set and the four numbers make this monster's own look out of it, so one source can give many different
/// sprites (a pale small wolf cub, a dark large blighted wolf). Lives in <see cref="NpcParams.Sprite"/>, i.e. inside the Sheet's <c>Npcs.Params</c>
/// JSON cell: no new Sheet column. Every number is NEUTRAL at its default and the neutral ones are left out of the cell
/// (<c>WhenWritingDefault</c>): authoring <c>{"Set":"wolf"}</c> alone draws the set as it was made.
/// </summary>
/// <param name="Set">The set id, <c>^[a-z][a-z0-9_]{2,40}$</c> (the set format's id rule); the clients load <c>/sprites/&lt;id&gt;/set.json</c>. Null/blank = no animated set (the static art stays).</param>
/// <param name="Scale">Size multiplier around the feet, the whole figure including what is clickable, the ring and the plate height (1 = as drawn, 0.7 = a cub). Must be &gt; 0.</param>
/// <param name="Brightness">Colour multiplier (1 = as drawn, &lt; 1 darker, &gt; 1 lighter). Must be &gt; 0.</param>
/// <param name="Contrast">Spread of the colours around mid grey (1 = as drawn, 0 = flat grey, &gt; 1 harder). Must be &gt;= 0.</param>
/// <param name="Hue">Hue rotation in degrees (0 = as drawn; 120 turns reds to greens). Any value, applied modulo 360.</param>
public record SpriteParams(string Set = null, double Scale = 1.0, double Brightness = 1.0, double Contrast = 1.0, double Hue = 0.0);
