// Crafting window (port of Godot craft_modal.gd): one row per recipe the NPC teaches, each with what it makes, its ingredients as "name have/need"
// (red while short) and a Craft button that is off until the server says the recipe can be made. The server re-sends CraftOpen after every craft,
// so the rows (and the have counts) are simply rebuilt in place (the scroll position is kept); the window never guesses a result itself.
// Opens from state.craft 'opened', closes on 'closed'. One unit per press.

import * as read from '../../model/read.js';
import { column, note, ListRow } from './parts.js';
import { t } from '../../i18n/index.js';

/** The detail lines under one recipe row: what it makes, every ingredient ("Iron Ore 1/3", `lacking` while short), the level it needs. */
export function recipeDetails(recipe) {
    const lines = [];
    const result = read.text(recipe, 'resultItemName');
    if (result !== '') lines.push({ text: t('window.craft.makes', { item: result }), lacking: false });
    for (const ing of read.list(recipe, 'ingredients')) {
        if (ing === null || typeof ing !== 'object' || Array.isArray(ing)) continue;
        const need = Math.trunc(read.num(ing, 'need'));
        const have = Math.trunc(read.num(ing, 'have'));
        lines.push({ text: t('window.craft.ingredient', { name: read.text(ing, 'name'), have, need }), lacking: have < need });
    }
    if (!read.flag(recipe, 'meetsLevel', true)) lines.push({ text: t('common.requires_level', { level: Math.trunc(read.num(recipe, 'minLevel', 1)) }), lacking: true });
    return lines;
}

export function createCraftWindow({ state, commands, manager }) {
    const craft = state.craft;
    const offs = [];

    const win = manager.createWindow({ id: 'craft', title: t('window.craft.title'), build: (w, innerW) => build(innerW) });

    function build(innerW) {
        const list = column(innerW, 6);
        if (craft.recipes.length === 0) list.add(note(t('window.craft.empty')));
        for (const recipe of craft.recipes) {
            const recipeId = read.intId(recipe.recipeId ?? 0);
            list.add(new ListRow({
                w: innerW,
                item: { icon: read.text(recipe, 'resultItemIcon'), name: read.text(recipe, 'resultItemName') || read.text(recipe, 'name') },
                text: read.text(recipe, 'name'),
                actionText: t('window.craft.craft'),
                disabled: !read.flag(recipe, 'canCraft'),
                details: recipeDetails(recipe),
                onAction: () => { if (craft.hasNpc()) commands.craftItem(craft.npcId, recipeId); },
            }));
        }
        return list;
    }

    function show() {
        win.setTitle(craft.npcName !== '' ? craft.npcName : t('window.craft.title'));
        win.open(); // an open window is rebuilt in place (a craft re-sends CraftOpen)
    }

    offs.push(craft.on('opened', show));
    offs.push(craft.on('closed', () => win.close()));

    return { win, show, dispose: () => offs.forEach((off) => off()) };
}
