// ItemIcon: the picture of one item in a square of `size` UI px. The image comes from the IconStore (ctx.icons) by the item's `icon` id; while it is
// loading, missing or the item has no id, a flat PLACEHOLDER tile is drawn instead: a faint tint with a border in the item's category colour (weapon /
// armor / consumable / material, logic/itemIcons.js) and the first letter of its name. Never an emoji.
//
//   new ItemIcon({ item, size, radius })   `item` is any entry with icon / name / equipSlot / use (an inventory item, a shop row, a recipe result)
//   icon.setItem(item)                shows another item (the same widget is reused)
//   icon.setDim(bool)                 faint (an empty / locked look)
// The picture FILLS the whole square and is clipped by a rounded rectangle of `radius` UI px (the icon art is a full-bleed square with its own background,
// docs/ICONS.md); the owner draws the border around it (an inventory cell insets the icon by its border width and passes the inner radius). A loaded
// picture draws no tile. The widget follows the store: when the picture arrives it swaps itself.

import { Sprite, Graphics } from '../../render/pixiDeps.js';
import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';
import { Panel } from './panel.js';
import { Label } from './label.js';
import { textStyle, placeholderStyleName } from '../core/theme.js';
import { CATEGORY, CATEGORY_COLOR, PLACEHOLDER_TILE, iconKey, itemCategory, placeholderLetter } from '../../logic/itemIcons.js';

/** The corner radius of a picture whose owner does not pass one. */
export const DEFAULT_RADIUS = 4;

export class ItemIcon extends Widget {
    constructor({ item = null, size = 40, radius = DEFAULT_RADIUS, ...o } = {}) {
        super({ ...o, w: size, h: size });
        this.size = size;
        this.radius = Math.max(0, radius);
        this.item = null;
        this.key = '';
        this._off = null;
        this.sprite = new Sprite();
        this.sprite.roundPixels = true;
        this.sprite.visible = false;
        this._mask = new Graphics();
        this._mask.roundRect(0, 0, size, size, this.radius).fill(0xffffff);
        this.tile = new Panel({ style: placeholderStyleName(CATEGORY.MATERIAL), w: size, h: size });
        this.letter = new Label({ text: '?', style: this._letterStyle(CATEGORY_COLOR[CATEGORY.MATERIAL]), w: size, h: size, valign: 'middle' });
        this.add(this.tile);
        this.tile.add(this.letter);
        this.node.addChild(this.sprite, this._mask);
        this.sprite.mask = this._mask;
        this.setItem(item);
    }

    _letterStyle(color) {
        return textStyle({ size: Math.round(this.size * PLACEHOLDER_TILE.letterRatio), color, bold: true, align: 'center' });
    }

    setItem(item) {
        this.item = item || null;
        this._unwatch();
        this.key = iconKey(item);
        const cat = itemCategory(item);
        this.tile.setStyle(placeholderStyleName(cat));
        this.letter.setStyle({ color: CATEGORY_COLOR[cat] });
        this.letter.setText(item ? placeholderLetter(item) : '');
        this._show();
        if (this.key && ctx.icons && ctx.icons.status(this.key) !== 'ready' && ctx.icons.status(this.key) !== 'missing') {
            this._off = ctx.icons.onLoaded(this.key, () => { this._off = null; this._show(); });
        }
        return this;
    }

    setDim(on) {
        this.alpha = on ? 0.4 : 1;
        return this;
    }

    /** True while the placeholder (not the picture) is what is drawn. */
    get placeholder() {
        return !this.sprite.visible;
    }

    _unwatch() {
        if (this._off) this._off();
        this._off = null;
    }

    _show() {
        const frame = this.key && ctx.icons ? ctx.icons.frameFor(this.key) : null;
        const rec = frame && ctx.registry && ctx.registry.frame ? ctx.registry.frame(frame) : null;
        if (!rec) {
            this.sprite.visible = false;
            this.tile.visible = Boolean(this.item);
            this._markDirty();
            return;
        }
        const k = Math.max(this.size / rec.w, this.size / rec.h); // cover: the square is filled, the overhang of a non-square picture is cut off
        this.sprite.texture = rec.texture;
        this.sprite.scale.set(k, k);
        this.sprite.position.set((this.size - rec.w * k) / 2, (this.size - rec.h * k) / 2);
        this.sprite.visible = true;
        this.tile.visible = false;
        this._markDirty();
    }

    onRescale() { this._show(); }

    onDestroy() {
        this._unwatch();
        this.sprite.mask = null;
        this.sprite.destroy({ texture: false });
        this._mask.destroy();
    }
}
