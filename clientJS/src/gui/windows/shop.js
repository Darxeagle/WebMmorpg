// Merchant window (port of ui/windows/shop.js, Godot shop_modal.gd + list_row.gd): the stock for sale, then the player's own sellable stacks below it
// (one vertical column in every window shape). Buy is disabled when the shop's gold line is below the price; the window is rebuilt on every Inventory
// update while it is open (a sale removes a stack) and on every ShopOpen (the server refreshes the stock after a purchase), keeping the scroll
// position. One unit per press, like Godot.
//
// Sell rule (mirrors MerchantController.TrySell): only bag stacks with price > 0, offered at max(1, floor(price / 2)) each.

import { num } from '../../logic/fmt.js';
import { intId } from '../../model/read.js';
import { column, caption, note, rule, text, TEXT, ListRow } from './parts.js';
import { t } from '../../i18n/index.js';

/** What the merchant pays for one unit. */
export function sellOffer(price) {
    return Math.max(1, Math.floor(Number(price) / 2));
}

export function createShopWindow({ state, commands, manager }) {
    const shop = state.shop;
    const inv = state.inventory;
    const offs = [];

    const win = manager.createWindow({ id: 'shop', title: t('window.shop.title'), build: (w, innerW) => build(innerW) });

    function buyColumn(w) {
        const col = column(w, 6);
        col.add(caption(t('window.shop.for_sale')));
        if (shop.items.length === 0) col.add(note(t('window.shop.no_items')));
        for (const item of shop.items) {
            const price = Number(item.price ?? 0);
            const templateId = intId(item.templateId ?? 0);
            col.add(new ListRow({
                w,
                item,
                text: t('window.shop.buy_row', { name: item.name ?? '', price: num(price) }),
                actionText: t('window.shop.buy'),
                disabled: Number(shop.gold) < price,
                onAction: () => { if (shop.hasMerchant()) commands.buyItem(shop.merchantId, templateId, 1); },
            }));
        }
        return col;
    }

    function sellColumn(w) {
        const col = column(w, 6);
        col.add(caption(t('window.shop.sell_header')));
        const sellable = inv.bagItems().filter((i) => Number(i.price ?? 0) > 0);
        if (sellable.length === 0) col.add(note(t('window.shop.nothing_to_sell')));
        for (const item of sellable) {
            const offer = sellOffer(item.price);
            const count = Math.trunc(Number(item.count ?? 1));
            const label = item.stackable && count > 1
                ? t('window.shop.sell_row_stack', { name: item.name ?? '', count, offer })
                : t('window.shop.sell_row', { name: item.name ?? '', offer });
            const objectId = intId(item.objectId ?? 0);
            col.add(new ListRow({
                w,
                item,
                text: label,
                actionText: t('window.shop.sell'),
                onAction: () => { if (shop.hasMerchant()) commands.sellItem(shop.merchantId, objectId, 1); },
            }));
        }
        return col;
    }

    function build(innerW) {
        const body = column(innerW, 10);
        if (shop.npcDescription !== '') body.add(text(shop.npcDescription, innerW, TEXT.dim));
        body.add(text(t('window.shop.your_gold', { gold: shop.gold }), innerW, TEXT.gold), rule(innerW));
        body.add(buyColumn(innerW), sellColumn(innerW));
        return body;
    }

    function show() {
        win.setTitle(shop.npcName !== '' ? shop.npcName : t('window.shop.title'));
        win.open();
    }

    offs.push(shop.on('opened', show));
    offs.push(shop.on('closed', () => win.close()));
    offs.push(inv.on('changed', () => { if (win.isOpen()) win.rebuild(); }));

    return { win, show, dispose: () => offs.forEach((off) => off()) };
}
