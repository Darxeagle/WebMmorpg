import { formatStats } from './statsFormat.js';
import { num } from './fmt.js';
import { t } from '../i18n/index.js';

/**
 * Pure content for an item's hover tooltip (name + price meta + stat / description lines), free of UI: a function builds
 * the content, the tooltip component just renders it. An equipped Weapon / Armor slot has no other way to inspect its own
 * stats / description: it isn't in the bag grid. Port of item_tooltip_text.gd.
 * Returns `{ name, meta, lines: [{ depth, text }] }`.
 */
export function buildItemTooltipContent(item) {
    if (!item || Object.keys(item).length === 0) return { name: '', meta: '', lines: [] };

    const lines = formatStats(item.itemStats).map((text) => ({ depth: 0, text }));
    const description = item.description == null ? '' : String(item.description);
    if (description !== '') lines.push({ depth: 0, text: description });

    const price = Number(item.price ?? 0);
    return {
        name: String(item.name ?? ''),
        meta: price > 0 ? t('item.price', { price: num(price) }) : '',
        lines,
    };
}
