// The HUD menu: round buttons Bag, Quests, the optional `extra` widget (the Auto-attack / Auto-battle buttons) and "More", which opens a dropdown
// (Journal, Settings, Switch Character, Log Out). A column upright (More on top), a row in landscape (More last); the gold is in the bag window.
// Port of ui/hud/topBar.js.
// It only emits intents on `events`: 'openWindow'(name) with name 'inventory' | 'quests' | 'journal' | 'settings', 'switch_character', 'logout'. Log Out is
// absent for guests and Telegram users (their session IS the account). A press anywhere outside the menu closes it.
//
//   const bar = createTopBar({ state, events, hit, doc, extra });    mount bar.widget (the strip); bar.menu is the dropdown: the layout places it under the
//   strip (it must be drawn above the quest tracker, so it is NOT a child of the strip);  bar.closeMenu();  bar.dispose()

import { Flow } from '../core/widget.js';
import { Label } from '../render/label.js';
import { Button } from '../render/button.js';
import { texts, textStyle, palette, metrics, tapSize } from '../core/theme.js';
import { ctx } from '../core/context.js';
import { createBinds } from './binds.js';
import { FramePanel, LabelPanel } from './framePanel.js';
import { t } from '../../i18n/index.js';

export const MENU_WIDTH = 150;
const ICON_STYLE = textStyle({ size: Math.round(metrics.fs * 1.3), color: palette.textHud });
const MORE_STYLE = textStyle({ size: metrics.fsSm, color: palette.textHud, bold: true });

/** A square-ish icon button: never narrower than the touch target (the DOM `.top-bar .btn { min-width: var(--tap) }`). */
class IconButton extends Button {
    onMeasure() {
        this.setMinSize(tapSize());
        super.onMeasure();
    }
}

export function createTopBar({ state, events, hit = null, doc = globalThis.document, extra = null }) {
    const binds = createBinds();
    const goldLabel = new Label({ text: '', style: texts.gold });
    const goldChip = new LabelPanel({ style: 'hud', label: goldLabel, padX: 9, padY: 4, tapMin: true, name: 'GoldChip' });
    const bar = new Flow({ dir: 'row', gap: 6, align: 'center', name: 'TopBar' });

    const menu = new FramePanel({ style: 'hud', w: MENU_WIDTH, padding: 6, gap: 4, name: 'MenuDropdown' });
    menu.visible = false;
    function closeMenu() {
        if (menu.visible) menu.visible = false;
    }
    function choose(name) {
        closeMenu();
        events.emit(name);
    }
    const inner = MENU_WIDTH - 12;
    const btnJournal = new Button({ text: t('hud.menu.journal'), w: inner, onTap: () => { closeMenu(); events.emit('openWindow', 'journal'); } });
    const btnSettings = new Button({ text: t('hud.menu.settings'), w: inner, onTap: () => { closeMenu(); events.emit('openWindow', 'settings'); } });
    const btnSwitch = new Button({ text: t('hud.menu.switch_character'), w: inner, onTap: () => choose('switch_character') });
    const btnLogout = new Button({ text: t('common.log_out'), kind: 'danger', w: inner, onTap: () => choose('logout') });
    menu.col.add(btnJournal, btnSettings, btnSwitch, btnLogout);

    const btnInv = new IconButton({ text: '\u{1F392}', textStyle: ICON_STYLE, onTap: () => events.emit('openWindow', 'inventory') });
    const btnQuests = new IconButton({ text: '\u{1F4DC}', textStyle: ICON_STYLE, onTap: () => events.emit('openWindow', 'quests') });
    const btnMenu = new IconButton({ text: t('hud.menu.more'), textStyle: MORE_STYLE, onTap: () => { menu.visible = !menu.visible; } });
    goldChip.visible = false; // the gold is in the bag window: the strip carries only the buttons
    bar.add(btnMenu, btnInv, btnQuests);
    if (extra) bar.add(extra);
    bar.add(goldChip);

    let player = null;
    let playerOff = null;
    function render() {
        goldLabel.setText(`\u{1F4B0} ${player ? player.gold : 0}`);
        btnLogout.visible = !(state.isGuest || state.isTelegram);
    }
    function bindPlayer(p) {
        if (playerOff) playerOff();
        player = p;
        playerOff = p ? p.on('changed', render) : null;
        closeMenu();
        render();
    }
    binds.on(state, 'self_player_changed', bindPlayer);
    binds.on(state, 'reset_done', closeMenu);

    // A press outside the menu closes it. The listener sits on the document in the CAPTURE phase, so it sees the press before the gui router
    // takes it; the press then goes on as usual (a slot still fires, the world still walks), like the DOM version's document listener.
    function insideMenu(start) {
        for (let w = start; w; w = w.parent) if (w === menu || w === btnMenu) return true;
        return false;
    }
    function onDocDown(e) {
        if (!menu.visible) return;
        if (hit && insideMenu(hit(e))) return; // hit(e) = the gui widget under the press (index.js)
        closeMenu();
    }
    if (doc && doc.addEventListener) {
        doc.addEventListener('pointerdown', onDocDown, true);
        binds.add(() => doc.removeEventListener('pointerdown', onDocDown, true));
    }

    bindPlayer(state.selfPlayer);
    return {
        widget: bar, menu, goldLabel, goldChip, buttons: { inventory: btnInv, quests: btnQuests, menu: btnMenu, journal: btnJournal, settings: btnSettings, switchCharacter: btnSwitch, logout: btnLogout },
        closeMenu, isMenuOpen: () => menu.visible, render, onDocDown,
        /** Upright: a column, More on top; landscape: a row, More last (rightmost). Always the round look of the mobile reference. */
        setPortrait(on) {
            bar.configure(on ? { dir: 'column', gap: 6, align: 'end' } : { dir: 'row', gap: 6, align: 'center' });
            goldChip.setStyle('pill');
            for (const b of [btnInv, btnQuests, btnMenu]) { b.setPill(true); b.setSquare(true); }
            for (const b of [goldChip, btnMenu, btnInv, btnQuests, extra]) if (b) bar.remove(b);
            for (const b of on ? [btnMenu, btnInv, btnQuests, extra] : [extra, btnQuests, btnInv, btnMenu]) if (b) bar.add(b);
            bar.add(goldChip);
        },
        dispose() {
            binds.dispose();
            if (playerOff) playerOff();
            playerOff = null;
            menu.destroy();
            bar.destroy();
        },
    };
}
