// The player's whole quest log, active and completed (port of ui/windows/questLog.js, Godot quest_log_modal.gd + quest_card.gd). Opened from the
// top bar's scroll button, independent of whether a quest dialogue is open. Each card: "Name - 2/5" (or "- completed"), the resolved objective,
// the description, a progress bar and Abandon (active quests only; it confirms first). A repeatable quest (a bounty) wears a tag under the title; handed
// in it reads "done today" instead of "completed", with its times-completed line (logTurnInHint) under it.
// Godot has no per-quest "track" toggle (the HUD tracker lists every active quest), so neither does this window.

import { Panel } from '../render/panel.js';
import { Label } from '../render/label.js';
import { Bar } from '../render/bar.js';
import { palette, textStyle, metrics } from '../core/theme.js';
import { objectiveTargetLabel, progressRatio, hasObjective, logTurnInHint, completedStatus, repeatableTag } from '../../logic/questObjectiveText.js';
import { num } from '../../logic/fmt.js';
import { intId, text as readText } from '../../model/read.js';
import { column, note, TEXT, actionButton } from './parts.js';
import { confirmAbandon } from './questDialogue.js';
import { t, tid } from '../../i18n/index.js';

const PAD = 10;
const TITLE_ACTIVE = textStyle({ size: metrics.fs, color: palette.gold, bold: true });
const TITLE_DONE = textStyle({ size: metrics.fs, color: palette.textMuted, bold: true });

export function createQuestLogWindow({ state, commands, manager, confirm }) {
    const quest = state.quest;
    const offs = [];
    const win = manager.createWindow({ id: 'quest-log', title: t('window.quests.title'), build: (w, innerW) => build(innerW) });

    function card(q, w) {
        const id = intId(q.questId ?? -1);
        const name = readText(q, 'name');
        const completed = readText(q, 'state') === 'Completed';
        const objectiveless = !hasObjective(q);
        let status = completed ? completedStatus(q) : `${num(q.progress ?? 0)}/${num(q.target ?? 0)}`;
        if (!completed && objectiveless) status = t(q.readyToTurnIn ? tid('quest.status.ready') : tid('quest.status.active')); // never "0/0"
        const panel = new Panel({ style: 'cell', w, h: 10 });
        const innerW = w - PAD * 2;
        const abandon = completed ? null : actionButton(t('quest.abandon'), { kind: 'danger', onTap: () => confirmAbandon(confirm, commands, id, name) });
        const title = new Label({ text: t('window.quests.card_title', { name, status }), style: completed ? TITLE_DONE : TITLE_ACTIVE, maxW: abandon ? innerW - abandon.w - 8 : innerW });
        const headH = Math.max(title.h, abandon ? abandon.h : 0);
        title.setPos(PAD, 8 + Math.round((headH - title.h) / 2));
        panel.add(title);
        if (abandon) {
            abandon.setPos(w - PAD - abandon.w, 8 + Math.round((headH - abandon.h) / 2));
            panel.add(abandon);
        }
        let y = 8 + headH + 5;
        const place = (label) => { label.setPos(PAD, y); panel.add(label); y += label.h + 5; };
        const tag = repeatableTag(q);
        if (tag !== '') place(new Label({ text: tag, style: TEXT.smallDim, maxW: innerW }));
        const objective = objectiveTargetLabel(q);
        if (objective) place(new Label({ text: objective, style: TEXT.goldHot, maxW: innerW }));
        const turnIn = logTurnInHint(q);
        if (turnIn !== '') place(new Label({ text: turnIn, style: TEXT.goldHot, maxW: innerW }));
        if (readText(q, 'description') !== '') place(new Label({ text: readText(q, 'description'), style: TEXT.body, maxW: innerW }));
        if (completed || !objectiveless) {
            const bar = new Bar({ w: innerW, h: 8, color: palette.questFill, text: false });
            bar.setValue(Math.round((completed ? 1 : Math.max(0, progressRatio(q))) * 1000), 1000);
            bar.setPos(PAD, y);
            panel.add(bar);
            y += 8;
        }
        panel.setSize(w, y + 8);
        return panel;
    }

    function build(innerW) {
        const list = column(innerW, 8);
        if (quest.log.length === 0) list.add(note(t('window.quests.none')));
        for (const q of quest.log) list.add(card(q, innerW));
        return list;
    }

    offs.push(quest.on('log_changed', () => win.rebuild()));

    return { win, dispose: () => offs.forEach((off) => off()) };
}
