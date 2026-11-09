// SceneImage: a registered texture frame shown at its natural size, shrunk (aspect kept) to fit maxW x maxH and centred in a box maxW wide
// (the quest dialogue's scene art; the DOM `.q-image` with max-width 100% / max-height 200px / object-fit contain).
//
//   new SceneImage({ frame: 'qscene:1', maxW: 400, maxH: 200 })      the frame must already be registered (renderer.registerTexture)
// Without a registered frame the widget is empty and 0 high.

import { Sprite } from '../../render/pixiDeps.js';
import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';

export class SceneImage extends Widget {
    constructor({ frame, maxW, maxH }) {
        super({ w: maxW });
        this.sprite = new Sprite();
        this.sprite.roundPixels = true;
        this.node.addChild(this.sprite);
        const rec = ctx.registry && ctx.registry.frame ? ctx.registry.frame(frame) : null;
        if (rec && rec.w > 0 && rec.h > 0) {
            const k = Math.min(1, maxW / rec.w, maxH / rec.h);
            this.sprite.texture = rec.texture;
            this.sprite.scale.set(k, k);
            this.sprite.position.set((maxW - rec.w * k) / 2, 0);
            this.h = Math.round(rec.h * k);
        } else {
            this.sprite.visible = false;
        }
    }

    onDestroy() { this.sprite.destroy({ texture: false }); }
}
