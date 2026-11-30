// Inventory window, laid out like the Lineage 2 one (planned in logic/inventoryLayout.js): the equipment paper doll on top (a 3 x 3 grid of square cells;
// the server has two equipment slots, Weapon and Armor, so those two are real and the other seven cells are dimmed and inert) with the character's level and
// summed equipment bonuses beside it, one "Item" tab strip with the number of stacks, the bag grid (6 cells across, empty cells drawn dark, a scrollbar),
// a detail bar for the selected stack and a footer with the gold. Item pictures are images (render/itemIcon.js), never emoji.
//
// One vertical column in every window shape: the window is a sheet (windows/frame.js), against the right edge in a landscape window; a low sheet
// gets a smaller cell size and a shorter bag, and scrolls as a whole when even that does not fit.
//
// Server-authoritative: it only displays the Inventory packet and sends equipItem / unequipItem / useItem. A tap on a cell (bag or an equipped one)
// selects it (a second tap deselects); the detail bar shows picture, name ("x3" for stacks), stats and lore, the sell price and one action: Unequip for a
// worn item, Equip for gear, "Use" for an item with `use` parameters. A selection whose item disappeared (sold, used up) is dropped on the next
// build. Bag cells show their tooltip on mouse hover only (the detail bar is the touch path); the equipped cells also open it by tap (D15).
//
// The window is rebuilt on every Inventory change / selection while it is open (cheap: text comes from the shared cache); the scroll position and the
// selection survive it. The level and the gold are plain labels the player model updates in place.

import { Widget } from '../core/widget.js';
import { Panel } from '../render/panel.js';
import { Label } from '../render/label.js';
import { ScrollView } from '../render/scrollView.js';
import { ItemIcon } from '../render/itemIcon.js';
import { palette, textStyle, metrics, ITEM_CELL_BORDER } from '../core/theme.js';
import { formatStats } from '../../logic/statsFormat.js';
import { buildItemTooltipContent } from '../../logic/itemTooltipText.js';
import { planInventory, gridCellCount, PAPER_DOLL, REAL_SLOTS, TAB_H, DETAIL_H, FOOTER_H, SB_RESERVE } from '../../logic/inventoryLayout.js';
import { num } from '../../logic/fmt.js';
import { useButtonLabel, buttonText } from '../../logic/itemUseText.js';
import { InventoryModel } from '../../model/inventoryModel.js';
import { intId } from '../../model/read.js';
import { TEXT, actionButton, caption as sectionCaption } from './parts.js';
import { t, tn, tid } from '../../i18n/index.js';

export const EQUIP_SLOTS = REAL_SLOTS;
/** The equipment slots the paper doll names (the server's enum names) -> the string id of their caption; a slot that is not listed shows its own name. */
const SLOT_IDS = Object.freeze({ Weapon: tid('inventory.slot.weapon'), Armor: tid('inventory.slot.armor') });
const slotName = (slot) => (Object.hasOwn(SLOT_IDS, slot) ? t(SLOT_IDS[slot]) : slot);
/** How often the Use button's countdown is re-read while a cooldown runs (the text only changes when a whole second passes). */
export const USE_TICK_MS = 250;
const CELL_RADIUS = 6; // the 'itemCell' / 'itemCellSel' panel styles' corner radius (gui/core/theme.js)
const COUNT_STYLE = textStyle({ size: metrics.fsSm, color: palette.white, bold: true, stroke: palette.black });
const SLOT_CAPTION = textStyle({ size: metrics.fsXs, color: palette.textFaint, align: 'center' });
const TAB_STYLE = textStyle({ size: metrics.fs, color: palette.gold, bold: true, align: 'center' });
const COUNT_NOTE = textStyle({ size: metrics.fsSm, color: palette.textDim, align: 'right' });
const LEVEL_NUM = textStyle({ size: Math.round(metrics.fs * 1.5), color: palette.goldHot, bold: true });
const HINT_CENTER = textStyle({ size: metrics.fsSm, color: palette.textMuted, align: 'center' });
const GOLD_NUM = textStyle({ size: metrics.fsLg, color: palette.gold, bold: true });

const idOf = (item) => intId(item.objectId ?? 0);
const hasText = (v) => v !== null && v !== undefined && String(v) !== '';

/**
 * One square cell: a bag stack or an equipment slot. `item` null = an empty cell (dark); `ghost` = a decorative paper-doll cell (dimmer, takes no
 * pointer). A tap selects; the mouse hover shows the tooltip (equipment cells also by touch, `tipOnTouch`).
 */
class ItemCell extends Panel {
    constructor({ item = null, size, selected = false, ghost = false, caption = '', tipOnTouch = false, onSelect = null }) {
        super({ style: item || selected ? (selected ? 'itemCellSel' : 'itemCell') : 'cell', w: size, h: size, interactive: Boolean(item) || Boolean(caption) });
        this.item = item;
        this._mouse = true;
        this._tipOnTouch = tipOnTouch;
        this._onSelect = onSelect;
        if (ghost) this.alpha = 0.45;
        if (item) {
            // The picture fills the cell inside its border (ITEM_CELL_BORDER) and is clipped by the cell's own rounded corner.
            const bw = ITEM_CELL_BORDER;
            const inner = size - bw * 2;
            const icon = new ItemIcon({ item, size: inner, radius: CELL_RADIUS - bw });
            icon.setPos(bw, bw);
            this.add(icon);
            const n = Math.trunc(Number(item.count ?? 1));
            if (item.stackable && n > 1) {
                const count = new Label({ text: String(n), style: COUNT_STYLE });
                count.setPos(size - 3 - count.w, size - 2 - count.h);
                this.add(count);
            }
            this.tooltip = () => (this._mouse || this._tipOnTouch ? buildItemTooltipContent(item) : null);
        } else if (caption) {
            const label = new Label({ text: caption, style: SLOT_CAPTION, w: size, h: size, valign: 'middle', maxW: size - 6, maxLines: 1, fitMin: 7 });
            this.add(label);
        }
    }

    onPointerDown(e) {
        this._mouse = e.type === 'mouse';
        return this.item ? true : false;
    }

    onEnter(e) {
        this._mouse = e.type === 'mouse';
    }

    onTap(e) {
        if (e.type === 'mouse' && e.button !== 0) return;
        if (this.item && this._onSelect) this._onSelect(idOf(this.item));
    }
}

/**
 * An invisible widget that keeps the Use button honest while its item's cooldown runs: every USE_TICK_MS it calls `step()` (which rewrites the
 * button) and goes off the gui's update list when `step()` says the cooldown is over. A window with no cooldown running never creates one, so an
 * idle inventory costs nothing per frame.
 */
class CooldownTicker extends Widget {
    constructor(step) {
        super({ w: 1, h: 1, name: 'UseTicker' });
        this._step = step;
        this._acc = 0;
        this.requestUpdate();
    }

    onUpdate(dtMs) {
        this._acc += dtMs;
        if (this._acc < USE_TICK_MS) return true;
        this._acc = 0;
        return this._step();
    }
}

export function createInventoryWindow({ gui, state, commands, manager, clock = null }) {
    const now = () => (clock ? clock.now() : Date.now());
    const inv = state.inventory;
    let selectedId = null;
    let gridSv = null;
    let gridOffset = 0;
    let levelLabel = null;
    let goldLabel = null;
    let playerOff = null;
    const offs = [];

    const win = manager.createWindow({
        id: 'inventory',
        title: t('window.inventory.title'),
        build: (w, innerW, availH) => build(innerW, availH),
        onOpen: () => { gridOffset = 0; },
        onClose: () => { gridSv = null; levelLabel = null; goldLabel = null; },
    });

    const findItem = (id) => inv.items.find((i) => idOf(i) === id) || null;

    function select(id) {
        selectedId = selectedId === id ? null : id;
        refresh();
    }

    function refresh() {
        if (!win.isOpen()) return;
        if (gridSv) gridOffset = gridSv.offset;
        win.rebuild();
    }

    // ---- the paper doll and the stats beside it ---------------------------------------------------------------------------------------
    function buildDoll(plan) {
        const doll = new Widget({ w: plan.paperW, h: plan.paperH });
        const step = plan.cell + plan.gap;
        PAPER_DOLL.forEach((rowSlots, r) => rowSlots.forEach((slot, c) => {
            const item = slot ? inv.equippedInSlot(slot) : null;
            const cell = new ItemCell({
                item, size: plan.cell, selected: item !== null && idOf(item) === selectedId, ghost: !slot, caption: slot && !item ? slotName(slot) : '', tipOnTouch: true, onSelect: select,
            });
            cell.setPos(c * step, r * step);
            doll.add(cell);
        }));
        return doll;
    }

    function buildStats(w, h) {
        const panel = new Panel({ style: 'cell', w, h });
        levelLabel = new Label({ text: String(state.selfPlayer ? state.selfPlayer.level : 1), style: LEVEL_NUM });
        const caption = sectionCaption(t('inventory.level'));
        caption.setPos(10, 8);
        levelLabel.setPos(10 + caption.w + 8, 6);
        panel.add(caption, levelLabel);
        const lines = formatStats(inv.stats);
        let y = 8 + Math.max(caption.h, levelLabel.h) + 8;
        const room = h - y - 6;
        const texts = lines.length === 0 ? [t('inventory.no_bonuses')] : lines;
        let used = 0;
        for (const line of texts) {
            const l = new Label({ text: line, style: lines.length === 0 ? TEXT.hint : TEXT.small, maxW: w - 20 });
            if (used + l.h > room) { l.destroy(); break; }
            l.setPos(10, y);
            panel.add(l);
            y += l.h + 2;
            used += l.h + 2;
        }
        return panel;
    }

    // ---- the bag ----------------------------------------------------------------------------------------------------------------------
    function buildTabs(w) {
        const strip = new Widget({ w, h: TAB_H });
        const tab = new Panel({ style: 'cellSel', w: 84, h: TAB_H });
        tab.add(new Label({ text: t('inventory.tab_item'), style: TAB_STYLE, w: 84, h: TAB_H, valign: 'middle', fitMin: 9 }));
        const count = new Label({ text: tn('inventory.item_count', inv.bagItems().length), style: COUNT_NOTE, w: w - 84 - 8, h: TAB_H, valign: 'middle', fitMin: 9 });
        count.setPos(84 + 8, 0);
        strip.add(tab, count);
        return strip;
    }

    function buildGrid(plan) {
        const bag = inv.bagItems();
        const viewW = plan.gridW + SB_RESERVE;
        const sv = new ScrollView({ w: viewW, h: plan.gridH, scrollbar: true });
        const total = gridCellCount(bag.length, plan.gridH, plan.cell, plan.gap, plan.cols);
        const cells = new Widget({ w: viewW });
        const step = plan.cell + plan.gap;
        for (let i = 0; i < total; i++) {
            const item = i < bag.length ? bag[i] : null;
            const cell = new ItemCell({ item, size: plan.cell, selected: item !== null && idOf(item) === selectedId, onSelect: select });
            cell.setPos((i % plan.cols) * step, Math.floor(i / plan.cols) * step);
            cells.add(cell);
        }
        cells.setSize(viewW, Math.ceil(total / plan.cols) * step - plan.gap);
        sv.addItem(cells);
        sv.state.setMax(Math.max(0, cells.h - plan.gridH));
        sv.scrollTo(gridOffset);
        gridSv = sv;
        return sv;
    }

    /**
     * The action button of the detail bar for the selected item: Unequip when it is worn, Equip for gear, the Use button for an item with use
     * parameters (label with the seconds left while its cooldown group cools down, disabled then; fixed width so the countdown never moves anything; a
     * ticker rewrites it once per tick), none otherwise.
     */
    function buildUseButton(item, bar) {
        const remaining = () => inv.cooldownRemainingMs(item, now());
        const ms = remaining();
        const longest = Math.max(ms, Number(InventoryModel.useOf(item).cooldownMs ?? 0));
        const probeIdle = actionButton(useButtonLabel(), { kind: 'primary' });
        const probeBusy = actionButton(buttonText(longest), { kind: 'primary' });
        const w = Math.max(probeIdle.w, probeBusy.w);
        probeIdle.destroy();
        probeBusy.destroy();
        const id = idOf(item);
        const btn = actionButton(buttonText(ms), { kind: 'primary', w, enabled: ms <= 0, onTap: () => { if (selectedId !== null) commands.useItem(id); } });
        if (ms > 0) {
            bar.add(new CooldownTicker(() => {
                const left = remaining();
                btn.setText(buttonText(left));
                btn.setEnabled(left <= 0);
                return left > 0;
            }));
        }
        return btn;
    }

    function actionFor(item, bar) {
        if (hasText(item.slot)) return actionButton(t('inventory.unequip'), { kind: 'primary', onTap: () => commands.unequipItem(String(item.slot)) });
        if (hasText(item.equipSlot)) return actionButton(t('inventory.equip'), { kind: 'primary', onTap: () => { if (selectedId !== null) commands.equipItem(selectedId); } });
        if (inv.isUsable(item)) return buildUseButton(item, bar);
        return null;
    }

    function buildDetail(item, w) {
        const bar = new Panel({ style: 'cell', w, h: DETAIL_H });
        if (!item) {
            bar.add(new Label({ text: t('inventory.tap_an_item'), style: HINT_CENTER, w, h: DETAIL_H, valign: 'middle' }));
            return bar;
        }
        const iconSize = DETAIL_H - 16;
        const icon = new ItemIcon({ item, size: iconSize });
        icon.setPos(8, 8);
        const mainX = 8 + iconSize + 10;
        const equip = actionFor(item, bar);
        const mainW = w - mainX - 8 - (equip ? equip.w + 8 : 0);
        const count = Math.trunc(Number(item.count ?? 1));
        const nameText = item.stackable && count > 1 ? t('item.stack', { name: item.name ?? '', count }) : String(item.name ?? '');
        const price = Number(item.price ?? 0);
        const name = new Label({ text: nameText, style: TEXT.strongBold, maxW: mainW });
        const parts = formatStats(item.itemStats);
        if (hasText(item.description)) parts.push(String(item.description));
        if (price > 0) parts.push(t('item.price', { price: num(price) }));
        const desc = parts.length > 0 ? new Label({ text: parts.join(' — '), style: TEXT.smallDim, maxW: mainW, maxLines: 2 }) : null;
        const textH = name.h + (desc ? 2 + desc.h : 0);
        let y = Math.max(4, Math.round((DETAIL_H - textH) / 2));
        name.setPos(mainX, y);
        bar.add(icon, name);
        if (desc) { desc.setPos(mainX, y + name.h + 2); bar.add(desc); }
        if (equip) {
            equip.setPos(w - 8 - equip.w, Math.round((DETAIL_H - equip.h) / 2));
            bar.add(equip);
        }
        return bar;
    }

    function buildFooter(w) {
        const bar = new Panel({ style: 'cell', w, h: FOOTER_H });
        const coin = new Panel({ style: 'coin', w: 16, h: 16 });
        coin.setPos(12, Math.round((FOOTER_H - 16) / 2));
        goldLabel = new Label({ text: num(state.selfPlayer ? state.selfPlayer.gold : 0), style: GOLD_NUM });
        goldLabel.setPos(12 + 16 + 8, Math.round((FOOTER_H - goldLabel.h) / 2));
        const caption = new Label({ text: t('inventory.gold'), style: textStyle({ size: metrics.fsSm, color: palette.textMuted, align: 'right' }), w: w - 12, h: FOOTER_H, valign: 'middle', fitMin: 9 });
        bar.add(coin, goldLabel, caption);
        return bar;
    }

    function build(innerW, availH) {
        if (selectedId !== null && !findItem(selectedId)) selectedId = null;
        const plan = planInventory({ innerW, availH });
        const body = new Widget({ w: innerW, h: plan.height });
        const selected = selectedId === null ? null : findItem(selectedId);
        // Every part is built into the rectangle planInventory gave it (logic/inventoryLayout.js: the stack / side arrangement lives only there).
        const makers = {
            doll: () => buildDoll(plan),
            stats: (r) => buildStats(r.w, r.h),
            tabs: (r) => buildTabs(r.w),
            grid: () => buildGrid(plan),
            detail: (r) => buildDetail(selected, r.w),
            footer: (r) => buildFooter(r.w),
        };
        for (const [name, rect] of Object.entries(plan.parts)) {
            const part = makers[name](rect);
            part.setPos(rect.x, rect.y);
            body.add(part);
        }
        return body;
    }

    function renderPlayer() {
        const p = state.selfPlayer;
        if (levelLabel) levelLabel.setText(String(p ? p.level : 1));
        if (goldLabel) goldLabel.setText(num(p ? p.gold : 0));
    }

    function bindPlayer(player) {
        if (playerOff) playerOff();
        playerOff = player ? player.on('changed', renderPlayer) : null;
        renderPlayer();
    }

    offs.push(inv.on('changed', refresh));
    offs.push(inv.on('item_used', refresh)); // starts the countdown even when no Inventory resend follows
    offs.push(state.on('self_player_changed', bindPlayer));
    offs.push(state.on('reset_done', () => { selectedId = null; }));
    bindPlayer(state.selfPlayer);

    return {
        win,
        selectedId: () => selectedId,
        dispose() {
            for (const off of offs) off();
            if (playerOff) playerOff();
        },
    };
}
