// Always-visible list of the player's Active quests (name, the repeatable tag of a bounty, "Kill: Keltir (0/3)"), under the top bar. Port of ui/hud/questTracker.js: refilled
// whenever the quest log changes (the entries are pooled). The DOM tracker never took pointers (pointer-events: none): neither does this one,
// so a tap on it reaches the world.
//   const tracker = createQuestTracker({ state });     mount tracker.widget;   tracker.dispose()
//   tracker.pin({ widget, setWidth(w), setGlass(on) })   puts one extra row at the top of the list, after the rows pinned before it (the bot prompt of hud/botBanner.js:
//   "Allow the bot to send messages"; the guest's "Log in" of hud/controlsPanel.js): it follows the tracker's width and glass look, shows and hides itself
//   (`widget.visible`), and keeps the list on screen while it is up; call `tracker.render()` after it changes. `TrackerNote` is the row they use: a tappable
//   tracker-looking plate with one line of gold text (hud/autoQuestRows.js builds its glowing "new auto quest" rows on it too).

import { Flow } from '../core/widget.js';
import { Label } from '../render/label.js';
import { textStyle, texts, palette, metrics } from '../core/theme.js';
import { trackerText, repeatableTag } from '../../logic/questObjectiveText.js';
import { createBinds } from './binds.js';
import { FramePanel } from './framePanel.js';

export const TRACKER_WIDTH = 230;
/** The upright HUD keeps the tracker this narrow (UI px): it is a hint over the world, not a panel. */
export const TRACKER_PORTRAIT_WIDTH = 168;
const PAD_X = 8;
const NAME_STYLE = textStyle({ size: metrics.fs, color: palette.gold, bold: true });
const OBJ_STYLE = texts.small;
const TAG_STYLE = textStyle({ size: metrics.fsSm, color: palette.textDim });

/** A tracker-looking row that is not a quest (the bot prompt, the guest's log-in): the same padding and gold bold name style; unlike the quest rows it takes the tap. */
export class TrackerNote extends FramePanel {
    /** `looks`: the panel styles of the plain and the glass (upright HUD) row; a row that wants to stand out (hud/autoQuestRows.js) brings its own. */
    constructor({ onTap, width = TRACKER_WIDTH, looks = { plain: 'hudDim', glass: 'hudGlass' }, name = 'TrackerNote' }) {
        super({ style: looks.plain, w: width, padding: { l: PAD_X, t: 4, r: PAD_X, b: 4 }, gap: 0, name });
        this._looks = looks;
        this._onTap = onTap;
        this.label = new Label({ text: '', style: NAME_STYLE, maxW: width - PAD_X * 2, maxLines: 2 });
        this.col.add(this.label);
        this.visible = false;
    }

    onTap() {
        this._onTap();
    }

    /** The tracker narrows (the portrait HUD) or widens: the text wraps to the new width. */
    fitWidth(w) {
        this.setWidth(w);
        this.label.setMaxWidth(w - PAD_X * 2, 2);
    }

    /** Glass (upright HUD): see-through panel, solid text with a dark outline: what the tracker does for its own rows. */
    paintGlass(on) {
        this.setStyle(on ? this._looks.glass : this._looks.plain);
        this.label.setStyle({ stroke: on ? palette.black : undefined });
    }

    /** The row in the shape `tracker.pin` takes. */
    entry() {
        return { widget: this, setWidth: (w) => this.fitWidth(w), setGlass: (on) => this.paintGlass(on) };
    }
}

export function createQuestTracker({ state, width: initialWidth = TRACKER_WIDTH }) {
    const binds = createBinds();
    let width = initialWidth;
    let glass = false;
    const list = new Flow({ dir: 'column', gap: 4, w: width, align: 'stretch', name: 'QuestTracker' });
    const entries = [];
    const pinned = [];

    /** Glass: only the panel is see-through, the text is solid and bright. */
    function paintEntry(e) {
        e.panel.setStyle(glass ? 'hudGlass' : 'hudDim');
        const edge = glass ? palette.black : undefined; // a dark outline keeps solid text readable on the clear glass
        e.qname.setStyle({ stroke: edge });
        e.qobj.setStyle({ color: glass ? palette.textHud : OBJ_STYLE.color, stroke: edge });
        e.qtag.setStyle({ color: glass ? palette.textHud : TAG_STYLE.color, stroke: edge });
    }

    function entryAt(i) {
        let e = entries[i];
        if (!e) {
            const panel = new FramePanel({ style: glass ? 'hudGlass' : 'hudDim', w: width, padding: { l: PAD_X, t: 4, r: PAD_X, b: 4 }, gap: 0, blocks: false, name: 'QuestEntry' });
            const qname = new Label({ text: '', style: NAME_STYLE, maxW: width - PAD_X * 2, maxLines: 2 });
            const qtag = new Label({ text: '', style: TAG_STYLE, maxW: width - PAD_X * 2, visible: false });
            const qobj = new Label({ text: '', style: OBJ_STYLE, maxW: width - PAD_X * 2 });
            panel.col.add(qname, qtag, qobj);
            list.add(panel);
            e = { panel, qname, qtag, qobj };
            entries.push(e);
            if (glass) paintEntry(e);
        }
        return e;
    }

    function render() {
        const active = state.quest.activeQuests();
        for (let i = 0; i < active.length; i++) {
            const e = entryAt(i);
            e.qname.setText(String(active[i].name ?? ''));
            const tag = repeatableTag(active[i]);
            e.qtag.setText(tag);
            e.qtag.visible = tag !== '';
            const line = trackerText(active[i]);
            e.qobj.setText(line);
            e.qobj.visible = line !== '';
            e.panel.visible = true;
        }
        for (let i = active.length; i < entries.length; i++) entries[i].panel.visible = false;
        list.visible = active.length > 0 || pinned.some((row) => row.widget.visible); // an empty list takes no room (and no column gap)
    }

    /** One extra row, first in the list (see the header). */
    function pin(row) {
        list.addAt(row.widget, pinned.length);
        pinned.push(row);
        row.setWidth(width);
        row.setGlass(glass);
        render();
    }

    /** Narrower (the portrait HUD shares the top row with the status panel) or back to the normal width: the text wraps to the new width. */
    function setWidth(w) {
        const next = Math.max(60, Math.round(w));
        if (next === width) return;
        width = next;
        list.setSize(width, list.h);
        for (const e of entries) {
            e.panel.setWidth(width);
            for (const l of [e.qname, e.qtag, e.qobj]) l.setMaxWidth(width - PAD_X * 2, l === e.qname ? 2 : 0);
        }
        for (const row of pinned) row.setWidth(width);
        list.invalidate();
    }

    /** Upright: the entries are see-through glass instead of the dim panel. */
    function setGlass(on) {
        if (on === glass) return;
        glass = on;
        for (const e of entries) paintEntry(e);
        for (const row of pinned) row.setGlass(glass);
    }

    binds.on(state.quest, 'log_changed', render);
    render();
    return {
        widget: list, entries, render, pin, setWidth, setGlass, width: () => width,
        dispose() {
            binds.dispose();
            list.destroy();
        },
    };
}
