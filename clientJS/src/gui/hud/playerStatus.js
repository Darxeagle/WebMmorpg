// Player status panel (top left): name, level, HP / MP / EXP bars with numbers. Port of ui/hud/playerStatus.js.
//   MP shows "-" until the first ManaUpdate (mana is owner-only on the wire). At the level cap the EXP bar is full and reads "MAX". A level-up glows the panel (a gold halo that fades in ~1.2 s).
//   Five quick taps on the head open the debug panel (perf/debugPanel.js): a phone has no devtools.
//
//   const status = createPlayerStatus({ state });     mount status.widget;   status.dispose()
//   status.pill        the PORTRAIT form (hud/index.js shows it instead of `widget` while gui.portrait): one rounded strip that sits between Telegram's own Close and
//                      menu buttons: the level at the left, HP and MP bars side by side, a thin EXP bar under them. Same model binding as the panel.
// Binding: `state` 'self_player_changed' / 'reset_done' pick the player; the player's 'changed' and 'level_up' drive the widgets. Values are
// written only when they changed (Label / Bar dedupe), nothing is rebuilt per frame.

import { Label } from '../render/label.js';
import { Bar } from '../render/bar.js';
import { Panel } from '../render/panel.js';
import { Widget } from '../core/widget.js';
import { texts, textStyle, palette } from '../core/theme.js';
import { requestOpen } from '../../perf/errorLog.js';
import { createTapCounter } from '../../perf/tapCounter.js';
import { createBinds } from './binds.js';
import { FramePanel, HeadRow } from './framePanel.js';
import { t } from '../../i18n/index.js';

export const PANEL_WIDTH = 170;
export const BAR_HEIGHT = 15;
/** How long the level-up halo takes to fade out (the DOM transition: 1.2 s). */
export const GLOW_MS = 1200;

const PILL_PAD = 4;
const PILL_GAP = 3;
const PILL_EXP_H = 4;
const PILL_LEVEL_STYLE = textStyle({ size: 13, color: palette.goldHot, bold: true, align: 'center' });

/**
 * The portrait status strip: a pill panel with the level number on the left, then HP | MP side by side, then a thin full-width EXP bar. Sized by
 * `setSize(w, h)` (the HUD gives it the header row's height); the bars share what is left. Five quick taps on the level open the debug panel.
 */
export class StatusPill extends Widget {
    constructor({ onDebugOpen, tapCounter }) {
        super({ name: 'StatusPill', w: 200, h: 30 });
        this.back = new Panel({ style: 'pillSm', blocks: true });
        this.levelLabel = new Label({ text: '', style: PILL_LEVEL_STYLE });
        this.levelHit = new Widget({ interactive: true, name: 'StatusLevel' });
        this.levelHit.onPointerDown = () => { if (tapCounter.tap()) onDebugOpen(); return true; };
        this.hp = new Bar({ kind: 'hp', colorByRatio: true, w: 60, h: 14 });
        this.mp = new Bar({ kind: 'mp', w: 60, h: 14 });
        this.exp = new Bar({ kind: 'exp', w: 100, h: PILL_EXP_H, text: false });
        this.add(this.back, this.levelHit, this.levelLabel, this.hp, this.mp, this.exp);
        this.onResize();
    }

    onResize() {
        const { w, h } = this;
        this.back.place(0, 0, w, h);
        const innerH = h - PILL_PAD * 2;
        const rowH = Math.max(8, innerH - PILL_EXP_H - PILL_GAP);
        // The level sits in the rounded left end: as wide as the pill is high.
        const levelW = Math.round(h * 0.9);
        this.levelHit.place(0, 0, levelW, h);
        this.levelLabel.place(Math.round((levelW - this.levelLabel.w) / 2), Math.round((h - this.levelLabel.h) / 2), this.levelLabel.w, this.levelLabel.h);
        const x0 = levelW;
        const right = w - Math.round(h * 0.45);
        const barsW = Math.max(20, right - x0);
        const half = Math.floor((barsW - PILL_GAP) / 2);
        this.hp.place(x0, PILL_PAD, half, rowH);
        this.mp.place(x0 + half + PILL_GAP, PILL_PAD, barsW - half - PILL_GAP, rowH);
        this.exp.place(x0, PILL_PAD + rowH + PILL_GAP, barsW, PILL_EXP_H);
    }
}

/** A halo drawn around the panel it is a child of: a clear box with a gold shadow, faded by alpha. */
const GLOW_STYLE = { fill: palette.black, fillAlpha: 0, border: 0, borderWidth: 0, radius: 4, shadow: { blur: 14, dy: 0, alpha: 0.9, color: palette.goldHot } };
/** One breath of a halo kept lit with `breathe(true)` (ms), and the strength it dims to. */
export const BREATHE_MS = 1800;
export const BREATHE_MIN = 0.3;

export class Glow extends Panel {
    /** `style`: another halo look (a smaller blur for a row that has little room around it). */
    constructor({ style = GLOW_STYLE } = {}) {
        super({ style, name: 'Glow', visible: false });
        this.setAnchor('fill');
        this._left = 0;
        this._breathing = false;
        this._phase = 0;
    }

    /** Keeps the halo lit and slowly breathing (BREATHE_MIN to full strength) until `breathe(false)` hides it: the "something new is waiting" cue. */
    breathe(on) {
        if (Boolean(on) === this._breathing) return;
        this._breathing = Boolean(on);
        this._left = 0;
        this._phase = 0;
        this.visible = this._breathing;
        if (this._breathing) {
            this.alpha = 1;
            this.requestUpdate();
        }
    }

    /** Lights the halo at full strength and lets it fade. */
    flash() {
        this._left = GLOW_MS;
        this.alpha = 1;
        this.visible = true;
        this.requestUpdate();
    }

    onUpdate(dtMs) {
        if (this._breathing) {
            this._phase = (this._phase + dtMs) % BREATHE_MS;
            this.alpha = BREATHE_MIN + (1 - BREATHE_MIN) * (0.5 + 0.5 * Math.cos((2 * Math.PI * this._phase) / BREATHE_MS));
            return true;
        }
        if (this._left <= 0) return false;
        this._left -= dtMs;
        if (this._left <= 0) { this.visible = false; return false; }
        this.alpha = this._left / GLOW_MS;
        return true;
    }
}

export function createPlayerStatus({ state, onDebugOpen = requestOpen, tapCounter = createTapCounter() }) {
    const binds = createBinds();
    const name = new Label({ text: '', style: texts.bodyStrong, maxW: 100, maxLines: 1 });
    const level = new Label({ text: '', style: texts.goldHot });
    const head = new HeadRow({ left: name, right: [level], name: 'StatusHead' });
    head.interactive = true;
    head.onPointerDown = () => { if (tapCounter.tap()) onDebugOpen(); return true; };
    const hp = new Bar({ kind: 'hp', colorByRatio: true, w: 100, h: BAR_HEIGHT });
    const mp = new Bar({ kind: 'mp', w: 100, h: BAR_HEIGHT });
    const exp = new Bar({ kind: 'exp', w: 100, h: BAR_HEIGHT });
    const pill = new StatusPill({ onDebugOpen, tapCounter });
    pill.visible = false;
    const panel = new FramePanel({ w: PANEL_WIDTH, name: 'PlayerStatus' });
    const glow = new Glow();
    panel.addAt(glow, 0);
    panel.col.add(head, hp, mp, exp);
    panel.visible = false;
    let player = null;
    let playerOffs = [];

    function render() {
        if (!player) return;
        name.setText(player.name);
        level.setText(t('hud.level', { level: player.level }));
        hp.setValue(player.hp, player.maxHp);
        if (player.hasMana && player.maxMp > 0) mp.setValue(player.mp, player.maxMp);
        else mp.setUnknown();
        if (player.isMaxLevel()) exp.setMax();
        else exp.setValue(player.exp, player.expToNext);
        pill.levelLabel.setText(String(player.level));
        pill.onResize(); // the level label's width changed
        pill.hp.setValue(player.hp, player.maxHp);
        if (player.hasMana && player.maxMp > 0) pill.mp.setValue(player.mp, player.maxMp);
        else pill.mp.setUnknown();
        if (player.isMaxLevel()) pill.exp.setMax();
        else pill.exp.setValue(player.exp, player.expToNext);
    }

    function bindPlayer(p) {
        for (const off of playerOffs) off();
        player = p;
        playerOffs = p ? [p.on('changed', render), p.on('level_up', () => glow.flash())] : [];
        panel.visible = Boolean(p);
        pill.visible = Boolean(p);
        render();
    }

    binds.on(state, 'self_player_changed', bindPlayer);
    binds.on(state, 'reset_done', () => { if (!state.selfPlayer) bindPlayer(null); });
    bindPlayer(state.selfPlayer);

    return {
        widget: panel, pill, name, level, hp, mp, exp, head, glow, render,
        dispose() {
            binds.dispose();
            for (const off of playerOffs) off();
            playerOffs = [];
            panel.destroy();
            pill.destroy();
        },
    };
}
