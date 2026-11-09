# The 3D world

The world (`src/world/world.tscn`, root `WorldView`, a `Node3D`) is a real 3D scene seen through an **orthographic camera
straight above** (strict top-down); every entity is a **camera-facing billboard** standing on its feet, like in
Don't Starve. The HUD, windows and all text above heads stay 2D (a `CanvasLayer` under the HUD). The server and the wire
protocol are untouched: the models still hold plain 2D positions in server px.

* **`WorldSpace`** (`src/logic/world_space.gd`) is the *only* place that converts between the two worlds: server `(x, y)` px
  ↔ scene `(x, 0, y)` × 0.01 (so +x is screen-right and +y screen-down), ground rays, billboard pick frames,
  the top-down camera pose (`top_down_pose`), the ortho size, the zoom maths, the camera-relative facing flip. Nothing else builds a `Vector3` from a world point.
* **`CameraRig`** follows the local player with an orthographic camera straight above them, never rotated: the look's zoom
  (`MapLook.zoom`) times the player's (mouse wheel / pinch), and the visible height grows for windows narrower than 16:9 so the reference
  1600×900 width always fits (the 2D "expand" stretch). Tokens are flat quads sorted by their feet (`BillboardBody.sorting_offset`); the picker
  takes the largest feet y among the rects hit, with its pads scaled to stay screen-sized, and a tree fades a plate only when it is drawn over it
  (docs/ground.md "Top-down").
* **Entities**: `TokenView` (and `NpcActorView`, `PlayerActorView`, `ResourceNodeView`, `GroundItemView`) draws ONE
  blended quad per entity (`BillboardBody`, `shaders/billboard_token.gdshader`): the baked halo blob tinted with the
  hostility colour composited under the sprite, or a fallback disc while the art is missing. The quad is parallel to the
  view (a horizontal quad extending toward screen-up). The selection ring is a flat `GroundMarker` at the feet; all blob shadows are one
  `ShadowBatch` MultiMesh. Facing flips by the heading relative to the camera (`ActorModel.facing_dir`,
  `WorldSpace.facing_left`).
* **Token styles** (`TokenStyle`, `MapLook.tokens`; experiment, off by default). How tokens look on the map is data (`MapLook.tokens`): a sprite grade (desaturation, fade toward the
  paper, muted halo, paper grain from the procedural ground noise, texture LOD bias), an ink outline (`ink_px` screen px, 8 taps of the silhouette alpha, round sprite +
  halo or the sprite alone), a sprite scale, and the ground shadow (`BLOB` today / `CAST` toward `FootprintMeshBuilder.SHADOW_DIR` as long as the figure is tall /
  `BASE` a flat ring in the token's own colour). `TokenStyle.DEFAULT` is today's tokens exactly (the shader skips everything: uniform branches, bit-identical
  output); the shipped look keeps it. `WorldView` hands the style of the current look to `BillboardBody.set_style` (static, like the flat view: one
  `ShaderMaterial` per body carrying the same numbers, no instance uniforms, no second shader) and to `ShadowBatch.set_style` (the same one MultiMesh and material
  switch mode by a uniform, so no style adds a draw call). Pick one without touching a look: `--tokens=<id>` (env `WEBRPG_TOKEN_STYLE`, `[world] tokens=`), ids
  `default tinted cast ink marker p1 p2 p3 p2w p2ws` (`p2w` white outline for players, `p2ws` plus the sprite's own shadow squashed and sheared inside its quad), or a tuning spec `p2:ink_px=1.5;desat=0.3;shadow=blob` (`TokenStyle.PROPERTIES`); a tool calls
  `WorldView.set_token_style`. Views opt into the base ring with `shadow_color()` (transparent = plain ink wash) and into the cast length with `shadow_height_px()`.
  Pictures and the decision: `.claude/design/walled-town/reports/tokens-proposal.md`; `gallery.tscn -- <dir> --only=tokens` + `tools/token_sheet.py` make them.
* **Over-head furniture** (name, HP/mana bars, level, cast arc, quest glyph, loot labels) is drawn in 2D on `WorldOverlay`
  at the projected screen point (`Camera3D.unproject_position`), one plate per entity, faded while a tree (resource node) is drawn over the unit.
* **Ground**: `GroundMeshBuilder` (pure) turns the map's colour zones into one mesh drawn
  unshaded without depth writes (painter's order = index order). Every zone is its colour with the client's noise, sampled in world space, with a soft ragged
  border grown outward from its polygon, under a parchment paper quad: see [ground.md](ground.md); the `flat` quality
  tier draws the plain zone colours. Buildings, rocks and forests are flat inked shapes of one more mesh (`FootprintMeshBuilder`, `LookMarks`), and
  a map with a fresh bake is drawn from its pre-rendered tiles instead (`BakedMapView`); none of it is a solid: nothing collides or blocks sight client-side. AoE circles, the aim reticle, the move marker and impact flashes are `GroundMarker`s (a procedural flat quad; the
  engine's `Decal` does not exist in the Compatibility renderer).
* **Picking** goes through `WorldPicker`: a ray against each billboard's rect (the largest feet y, i.e. the one drawn on top, wins, kind order breaks
  ties; pads and minimum size, in screen px, keep small things clickable) and a ray against the ground plane for moves and ground-skill
  aiming. `WorldClickController.handle_click_on(button, hit, ground, force)` takes the result; `handle_click` (a ground
  position) stays for tests and tools.
* **Draw order is depth**, not node order: blended things draw ascending by `RenderBands` tier (ground, ground markers, shadows,
  bodies, flashes), then back to front by their feet. Sprites (bodies) are always drawn AFTER the
  ground and order among themselves by the depth of the upright plane through their feet, nothing else. Never
  layer parts of one entity with `render_priority`.
* **Web rules** (the build must run in a browser, on weak devices): one quad per entity, few shader variants, no instance
  uniforms (broken on 4.7.2 web: one `ShaderMaterial` per view), no real lights, MSAA off, one merged ground mesh, one
  overlay. Colours are written as authored (the Compatibility renderer is sRGB end to end). Web parity was a requirement of
  the Don't Starve-style rebuild (weak devices): a new world visual has to fit this budget, not only look right on desktop.
* **Headless facts** (what the tests and `validate_scenes.sh` can and cannot see): `Camera3D` rays and `unproject_position`
  work in a `SubViewport` under `--headless`, which is why the world tests run the real scene in a 1600x900 `SubViewport`
  (the headless root window is 1600x1600 and has no current camera); the dummy renderer compiles no spatial shader, so a
  shader typo shows up only in the gallery's PNGs (`validate_scenes.sh` will not catch it); what is written into a
  `MultiMesh` cannot be read back headless.
* **Not verified** (as recorded when the world was rebuilt in 3D; nothing since is on record): the visuals by eye (shader
  output, colours, sorting, plate placement; the gallery PNGs are the only check there is), the web export on a real phone (it exports and runs in a
  desktop browser, see [web-build.md](web-build.md)), MSAA and frame cost on web, and `tools/e2e.tscn` against the live server with the 3D world (the
  last green run on record predates it).
