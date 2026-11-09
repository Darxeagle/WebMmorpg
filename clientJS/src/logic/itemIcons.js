// Item icons are IMAGES keyed by the server's `icon` id (ItemTemplate.Icon: snake_case, `[a-z0-9_]+`), never emoji. The file for an id lives at
// `/icons/items/<id>.png` (shared/icons/items, spec in docs/ICONS.md). This file is the pure half: the id and its URL, the item's category (the colour of the
// placeholder tile's border while the picture is missing or still loading) and the placeholder's letter. The loading half is gui/render/iconStore.js,
// the drawing half gui/render/itemIcon.js.

// The one client-side icon-id pattern. The server side: tools/LocationSync/ConfigBuilder.cs (validates the authored Icon) and ItemTemplate.DefaultIconKey
// (derives one from a name); tests/ItemIconKeyTests.cs checks the derived ids match this pattern. Change the rule in all three places together.
export const ICON_ID = /^[a-z0-9_]+$/;
export const ICON_BASE = '/icons/items/';

/** What the placeholder tile and the border colour are decided by (no rarity exists in the item data: category it is). */
export const CATEGORY = Object.freeze({ WEAPON: 'weapon', ARMOR: 'armor', CONSUMABLE: 'consumable', MATERIAL: 'material' });

/** Border / letter colour of each category (0xRRGGBB). */
export const CATEGORY_COLOR = Object.freeze({
    [CATEGORY.WEAPON]: 0xd08a5a,
    [CATEGORY.ARMOR]: 0x7fa6c8,
    [CATEGORY.CONSUMABLE]: 0x7fbf7f,
    [CATEGORY.MATERIAL]: 0xb7ac8f,
});

/**
 * The look of the placeholder tile, shared by the gui tile (gui/core/theme.js, gui/render/itemIcon.js) and the world's loot token (world/tokenFrames.js):
 * a tint of the category colour at `fillAlpha`, a border of `borderWidth` px in it, and the letter at `letterRatio` of the tile size. A new category is
 * one new entry in CATEGORY / CATEGORY_COLOR / itemCategory(); the panel styles and the placeholder lookup follow from them.
 */
export const PLACEHOLDER_TILE = Object.freeze({ fillAlpha: 0.14, borderWidth: 2, letterRatio: 0.5 });

/** The item's icon id from an item entry / ground item / recipe result (`icon`), or '' when it has none or it is not a valid id. */
export function iconKey(item) {
    const k = item && typeof item.icon === 'string' ? item.icon.trim() : '';
    return ICON_ID.test(k) ? k : '';
}

/** The URL path of an icon id (`/icons/items/5_iron_sword.png`), resolved against the static origin by net/assets.js assetUrl(). */
export function iconPath(key) {
    return `${ICON_BASE}${key}.png`;
}

/** weapon / armor by the slot the item fits, consumable when it carries use parameters, otherwise material. */
export function itemCategory(item) {
    const slot = String((item && item.equipSlot) ?? '');
    if (slot === 'Weapon') return CATEGORY.WEAPON;
    if (slot === 'Armor') return CATEGORY.ARMOR;
    const use = item ? item.use : null;
    if (use && typeof use === 'object') return CATEGORY.CONSUMABLE;
    return CATEGORY.MATERIAL;
}

/** The one capital letter a placeholder tile shows: the first letter or digit of the name ('?' for a nameless item). */
export function placeholderLetter(item) {
    const name = String((item && item.name) ?? '');
    const m = name.match(/[\p{L}\p{N}]/u);
    return m ? m[0].toUpperCase() : '?';
}
