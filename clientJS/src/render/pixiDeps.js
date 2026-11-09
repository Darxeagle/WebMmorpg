// The ONLY file that names Pixi's internals. The package `exports` hides the minimal WebGL build, so these are file imports into the
// pinned pixi.js (8.22.0): re-check the paths when the version changes. Measured: ~104 KB gzip vs 153 KB for `import { Application, ... }`.
export { WebGLRenderer } from '../../node_modules/pixi.js/lib/rendering/renderers/gl/WebGLRenderer.mjs';
export { Container } from '../../node_modules/pixi.js/lib/scene/container/Container.mjs';
export { Sprite } from '../../node_modules/pixi.js/lib/scene/sprite/Sprite.mjs';
export { Graphics } from '../../node_modules/pixi.js/lib/scene/graphics/shared/Graphics.mjs';
export { GraphicsContext } from '../../node_modules/pixi.js/lib/scene/graphics/shared/GraphicsContext.mjs';
export { Texture } from '../../node_modules/pixi.js/lib/rendering/renderers/shared/texture/Texture.mjs';
export { ImageSource } from '../../node_modules/pixi.js/lib/rendering/renderers/shared/texture/sources/ImageSource.mjs';
export { CanvasSource } from '../../node_modules/pixi.js/lib/rendering/renderers/shared/texture/sources/CanvasSource.mjs';
export { Rectangle } from '../../node_modules/pixi.js/lib/maths/shapes/Rectangle.mjs';
import '../../node_modules/pixi.js/lib/rendering/init.mjs';
import '../../node_modules/pixi.js/lib/scene/graphics/init.mjs';
// In-canvas GUI (src/gui): procedural 9-slice panels. Masks (the ScrollView clip) need nothing extra: the stencil mask pipe is part of the shared render pipes.
export { NineSliceSprite } from '../../node_modules/pixi.js/lib/scene/sprite-nine-slice/NineSliceSprite.mjs';
// The WebGL pipe only (sprite-nine-slice/init.mjs would also pull in the Canvas renderer's pipe).
import { extensions } from '../../node_modules/pixi.js/lib/extensions/Extensions.mjs';
import { NineSliceSpritePipe } from '../../node_modules/pixi.js/lib/scene/sprite-nine-slice/NineSliceSpritePipe.mjs';
extensions.add(NineSliceSpritePipe);
