// The single-quest window (port of ui/windows/questDialogue.js, Godot quest_dialogue_modal.gd): optional scene art, the quest name, its resolved
// objective, the spoken offer text, the plain "what to do" description, a progress bar for an accepted quest, the reward line and one primary
// action at the bottom, plus Abandon for an active quest. Three views of the one quest:
//   * offer: the spoken offer, "Accept", and "Hand in to <NPC>" when the offer names a different finisher;
//   * in progress (accepted, not finished): objective, description, progress bar, a "Report to <NPC>" line when somebody else finishes it,
//     and a disabled "In progress" button;
//   * completion (accepted and readyToTurnIn): quest name, the finisher's completionText (no prose block when absent), the reward and a
//     primary "Complete Quest" button.
// A quest with no objective has no objective line and no progress bar in any view.
//
// It only opens when there is exactly ONE quest (offerable + active) to show; with 2+ the window closes and clicking the NPC again reaches the
// gossip menu. The window never closes itself on a click: a failed accept keeps it up, and the server's NpcDialogueClose (after a successful
// accept / turn-in) closes it (QuestModel.closeDialogueOf). Abandon asks `confirm` first (all progress is lost).
//
// A fourth way in, with no NPC: `showAuto(questId)` (a tap on a glowing tracker row, hud/autoQuestRows.js) opens the offer view of an AUTO quest, one the game
// offers by itself (QuestModel.autoOffers). The title is "New quest" instead of an NPC's name, and Accept sends AcceptAutoQuest. The server answers an accept
// with no NpcDialogueClose: the window follows the offer list instead and closes the moment the quest is no longer in it (accepted, or no longer offered).
//
// The scene image (quest.imageLink) is fetched through `loadImage(link)` (net/assets.js on the static host), registered as a texture frame while the
// window shows that quest and released when it closes; the window is rebuilt with the picture once it arrives. A failed fetch just leaves no picture.

import { Bar } from '../render/bar.js';
import { ScrollView } from '../render/scrollView.js';
import { palette, tapSize } from '../core/theme.js';
import { objectiveTargetLabel, rewardLine, progressRatio, reportHint, handInHint, repeatableTag } from '../../logic/questObjectiveText.js';
import { num } from '../../logic/fmt.js';
import { autoQuestKicker } from '../../logic/autoQuest.js';
import { intId, text as readText } from '../../model/read.js';
import { column, rule, text, TEXT, actionButton } from './parts.js';
import { SceneImage } from './sceneImage.js';
import { t, tid } from '../../i18n/index.js';

const MAX_IMAGE_H = 200;

export function confirmAbandon(confirm, commands, questId, questName) {
    return confirm.ask(t('quest.abandon_confirm', { name: questName }), t('quest.abandon')).then((yes) => {
        if (yes) commands.cancelQuest(questId);
        return yes;
    });
}

export function createQuestDialogueWindow({ gui, state, commands, manager, confirm, loadImage = null }) {
    const quest = state.quest;
    const offs = [];
    let current = null; // { q, active, auto } of the quest on show; `auto`: opened with no NPC (the offer view of an auto quest)
    const scene = { url: '', frame: '', token: 0 };
    let disposed = false;

    const win = manager.createWindow({
        id: 'quest-dialogue',
        title: t('common.npc'),
        build: (w, innerW, availH) => build(innerW, availH),
        onClose: () => dropImage(),
    });

    function dropImage() {
        scene.token++;
        scene.url = '';
        if (scene.frame) gui.renderer.registry.unregister(scene.frame);
        scene.frame = '';
    }

    /** Starts fetching the picture of the quest on show unless that one is already loaded / loading. */
    function ensureImage(url) {
        if (url === scene.url) return;
        dropImage();
        scene.url = url;
        if (url === '' || !loadImage) return;
        const token = scene.token;
        Promise.resolve(loadImage(url)).then((bitmap) => {
            if (disposed || token !== scene.token) {
                if (bitmap && bitmap.close) bitmap.close();
                return;
            }
            const id = `qscene:${token}`;
            gui.renderer.registerTexture(id, bitmap, { atlas: false, pivotX: 0, pivotY: 0 });
            scene.frame = id;
            if (win.isOpen()) win.rebuild();
        }).catch(() => { /* no picture: the window works without it */ });
    }

    function build(innerW, availH) {
        const story = column(innerW, 8);
        const { q, active, auto } = current;
        if (scene.frame) story.add(new SceneImage({ frame: scene.frame, maxW: innerW, maxH: Math.min(MAX_IMAGE_H, Math.floor(availH * 0.4)) }));
        const questId = intId(q.questId ?? -1);
        const questName = readText(q, 'name');
        story.add(text(questName, innerW, TEXT.name));
        const tag = repeatableTag(q); // "repeatable" on a bounty, in every view
        if (tag !== '') story.add(text(tag, innerW, TEXT.smallDim));
        const completion = active && Boolean(q.readyToTurnIn);
        const label = completion ? '' : objectiveTargetLabel(q) || '';
        if (label !== '') story.add(text(label, innerW, TEXT.goldHot));
        // The prose block: the finisher's completion text in the completion view, the spoken offer otherwise.
        const prose = readText(q, completion ? 'completionText' : 'text');
        if (prose !== '') story.add(text(prose, innerW, TEXT.dim));
        if (!completion && readText(q, 'description') !== '') story.add(text(readText(q, 'description'), innerW, TEXT.body));
        const hereName = auto ? '' : quest.npcName; // no NPC here: the finisher is always named
        const hint = completion ? '' : active ? reportHint(q, hereName) : handInHint(q, hereName);
        if (hint !== '') story.add(text(hint, innerW, TEXT.goldHot));
        const ratio = completion ? -1 : progressRatio(q);
        if (ratio >= 0) {
            const progress = column(innerW, 3);
            progress.add(text(`${num(q.progress ?? 0)}/${num(q.target ?? 0)}`, innerW, TEXT.smallDim));
            const bar = new Bar({ w: innerW, h: 8, color: palette.questFill, text: false });
            bar.setValue(Math.round(ratio * 1000), 1000);
            progress.add(bar);
            story.add(progress);
        }
        story.add(rule(innerW));
        const reward = rewardLine(q);
        if (reward !== '') story.add(text(reward, innerW, TEXT.hud));
        const actions = column(innerW, 8);
        actions.add(rule(innerW));
        let acceptText;
        let acceptEnabled;
        if (active) {
            acceptEnabled = completion;
            acceptText = t(completion ? tid('quest.complete') : tid('quest.in_progress'));
        } else {
            const meets = q.meetsLevel !== false;
            acceptEnabled = meets;
            acceptText = meets ? t('quest.accept') : t('common.requires_level', { level: num(q.minLevel ?? 1) });
        }
        actions.add(actionButton(acceptText, {
            w: innerW,
            kind: completion || !active ? 'primary' : 'normal',
            enabled: acceptEnabled,
            onTap: () => {
                if (auto) {
                    if (quest.autoOffer(questId)) commands.acceptAutoQuest(questId);
                    return;
                }
                if (questId === -1 || !quest.hasDialogue()) return;
                if (active) commands.turnInQuest(quest.npcId, questId);
                else commands.acceptQuest(quest.npcId, questId);
            },
        }));
        if (active && !completion) actions.add(actionButton(t('quest.abandon'), { w: innerW, kind: 'danger', h: Math.round(tapSize()), onTap: () => { if (questId !== -1) confirmAbandon(confirm, commands, questId, questName); } }));
        // The story scrolls when it does not fit; the action buttons stay in view under it.
        story.layoutTree();
        actions.layoutTree();
        const body = column(innerW, 8);
        const room = availH - actions.h - 8;
        if (story.h > room) {
            const sv = new ScrollView({ w: innerW, h: room });
            sv.addItem(story);
            body.add(sv);
        } else {
            body.add(story);
        }
        body.add(actions);
        return body;
    }

    /** The window is open on an auto quest: no NPC dialogue holds it, so a dialogue that clears is not its business. */
    function autoOnShow() {
        return current !== null && current.auto && win.isOpen();
    }

    function onDialogue() {
        if (!quest.hasDialogue()) {
            if (!autoOnShow()) win.close();
            return;
        }
        win.setTitle(quest.npcName !== '' ? quest.npcName : t('common.npc'));
        if (quest.offerable.length + quest.active.length !== 1) {
            win.close();
            return;
        }
        const active = quest.active.length === 1;
        const q = active ? quest.active[0] : quest.offerable[0];
        current = { q, active, auto: false };
        ensureImage(readText(q, 'imageLink'));
        win.open();
    }

    /** Opens the offer of the auto quest `questId` (no NPC); nothing happens when the quest is not on offer (any more). */
    function showAuto(questId) {
        const q = quest.autoOffer(questId);
        if (!q) return;
        current = { q, active: false, auto: true };
        win.setTitle(autoQuestKicker());
        ensureImage(readText(q, 'imageLink'));
        win.open();
    }

    /** The server sent a new offer list: the window of a quest that dropped out of it closes (it was accepted); one still offered shows the fresh entry. */
    function onAutoOffers() {
        if (!autoOnShow()) return;
        const q = quest.autoOffer(intId(current.q.questId));
        if (!q) {
            win.close();
            return;
        }
        current = { q, active: false, auto: true };
        win.rebuild();
    }

    offs.push(quest.on('dialogue_changed', onDialogue));
    offs.push(quest.on('auto_offers_changed', onAutoOffers));

    return {
        win,
        show: onDialogue,
        showAuto,
        dispose() {
            disposed = true;
            offs.forEach((off) => off());
            dropImage();
        },
    };
}
