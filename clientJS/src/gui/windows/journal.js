// The journal window (port of Godot discovery_modal.gd + log_card.gd): the discovery log and the achievements, two sections switched by a toggle
// strip. Each shows its "N/total" bar on top and one card per entry in the server's order; an entry not earned yet is dimmed but keeps its name
// (the list tells the player what is left to find). Read-only: the server pushes both logs (state.discovery), nothing is requested. Opened from the
// top bar's menu (hudEvents 'openWindow' 'journal'); re-rendered in place on every state.discovery 'changed'. The section survives a close.
// The strings are Russian, the owner's choice for the onboarding windows (onboarding DECISIONS.md Q1).

import { Panel } from '../render/panel.js';
import { Label } from '../render/label.js';
import { Bar } from '../render/bar.js';
import { palette, textStyle, metrics } from '../core/theme.js';
import * as read from '../../model/read.js';
import { discoveryState, achievementState, titleLine, EMPTY_DISCOVERIES, EMPTY_ACHIEVEMENTS } from '../../logic/discoveryText.js';
import { column, note, TEXT, ToggleStrip } from './parts.js';

export const JOURNAL_TITLE = 'Журнал';
export const SECTION_LABELS = Object.freeze(['Открытия', 'Достижения']);
export const SECTION_DISCOVERIES = 0;
export const SECTION_ACHIEVEMENTS = 1;
/** How much of a not-yet-earned card shows through. */
export const DIM_ALPHA = 0.55;

const PAD = 10;
const NAME_STYLE = textStyle({ size: metrics.fs, color: palette.gold, bold: true });

/**
 * One journal card (Godot LogCard): a name, a state on its right, an optional description and an optional extra line (the title an
 * achievement grants). `dimmed` is a card that is not earned yet.
 */
export class LogCard extends Panel {
    constructor({ w, name, state, description = '', extra = '', dimmed = false }) {
        super({ style: 'cell', w, h: 10 });
        const innerW = w - PAD * 2;
        const stateLabel = new Label({ text: state, style: TEXT.smallDim });
        const nameLabel = new Label({ text: name, style: NAME_STYLE, maxW: Math.max(40, innerW - stateLabel.w - 8) });
        const headH = Math.max(nameLabel.h, stateLabel.h);
        nameLabel.setPos(PAD, 8 + Math.round((headH - nameLabel.h) / 2));
        stateLabel.setPos(w - PAD - stateLabel.w, 8 + Math.round((headH - stateLabel.h) / 2));
        this.add(nameLabel, stateLabel);
        let y = 8 + headH;
        const place = (label) => { y += 4; label.setPos(PAD, y); this.add(label); y += label.h; };
        this.descLabel = description !== '' ? new Label({ text: description, style: TEXT.body, maxW: innerW }) : null;
        this.extraLabel = extra !== '' ? new Label({ text: extra, style: TEXT.goldHot, maxW: innerW }) : null;
        if (this.descLabel) place(this.descLabel);
        if (this.extraLabel) place(this.extraLabel);
        this.nameLabel = nameLabel;
        this.stateLabel = stateLabel;
        this.setSize(w, y + 8);
        this.alpha = dimmed ? DIM_ALPHA : 1;
    }
}

export function createJournalWindow({ state, manager }) {
    const model = state.discovery;
    const offs = [];
    let section = SECTION_DISCOVERIES;
    let strip = null;

    const win = manager.createWindow({
        id: 'journal',
        title: JOURNAL_TITLE,
        build: (w, innerW) => build(innerW),
        onClose: () => { strip = null; },
    });

    function showSection(index) {
        section = index;
        if (strip) strip.select(index);
        win.rebuild();
    }

    function card(entry, discoveries, w) {
        if (discoveries) {
            return new LogCard({ w, name: read.text(entry, 'name'), state: discoveryState(entry), dimmed: !read.flag(entry, 'discovered') });
        }
        return new LogCard({
            w,
            name: read.text(entry, 'name'),
            state: achievementState(entry),
            description: read.text(entry, 'description'),
            extra: titleLine(entry),
            dimmed: !read.flag(entry, 'unlocked'),
        });
    }

    function build(innerW) {
        const body = column(innerW, 8);
        strip = new ToggleStrip({ w: innerW, labels: SECTION_LABELS, selected: section, onChoose: showSection });
        body.add(strip);
        const discoveries = section === SECTION_DISCOVERIES;
        const entries = discoveries ? model.discoveries : model.achievements;
        if (entries.length === 0) {
            body.add(note(discoveries ? EMPTY_DISCOVERIES : EMPTY_ACHIEVEMENTS, innerW));
            return body;
        }
        const bar = new Bar({ w: innerW, h: 14, kind: 'plain', color: palette.questFill });
        if (discoveries) bar.setValue(model.discovered, model.total);
        else bar.setValue(model.unlockedAchievements(), entries.length);
        body.add(bar);
        const list = column(innerW, 6);
        for (const entry of entries) list.add(card(entry, discoveries, innerW));
        body.add(list);
        return body;
    }

    offs.push(model.on('changed', () => win.rebuild()));

    return {
        win,
        section: () => section,
        showSection,
        dispose: () => offs.forEach((off) => off()),
    };
}
