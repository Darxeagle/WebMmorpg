import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ListRow } from '../../../src/gui/windows/parts.js';
import { SceneImage } from '../../../src/gui/windows/sceneImage.js';
import { Bar } from '../../../src/gui/render/bar.js';
import { makeHarness, flush, findAll, find, labelWith, labels, buttonWith, tap, tapAt } from './harness.js';

let t;
let imageLoads;
let imageResolve;
beforeEach(() => {
    imageLoads = [];
    t = makeHarness({
        staticBase: 'http://static.test',
        loadImage: (link) => new Promise((resolve) => { imageLoads.push(link); imageResolve = resolve; }),
    });
});
afterEach(() => t.dispose());

const win = (name) => t.windows.windows[name].win;
const panel = (name) => win(name).panel;
const rowsOf = (root) => findAll(root, (w) => w instanceof ListRow);

describe('gossip window', () => {
    const OPTIONS = [
        { kind: 'Quest', name: 'Keltir Hunt', questId: 4, indicator: 'GoldExclamation' },
        { kind: 'Quest', name: 'Old Debts', questId: 0, indicator: 'GrayQuestion' },
        { kind: 'Merchant', name: 'Browse wares', indicator: null },
    ];

    it('shows the greeting, a titled window and one row per option with its glyph', () => {
        t.state.gossip.setData({ npcId: -5, npcName: 'Elder', greetingText: 'Well met.', options: OPTIONS });
        expect(win('gossip').isOpen()).toBe(true);
        expect(labelWith(panel('gossip'), 'Elder')).toBeTruthy();
        expect(labelWith(panel('gossip'), 'Well met.')).toBeTruthy();
        const rows = rowsOf(panel('gossip'));
        expect(rows.map((r) => r.label.text)).toEqual(['Keltir Hunt', 'Old Debts', 'Browse wares']);
        expect(rows.map((r) => (r.glyph ? r.glyph.text : null))).toEqual(['!', '?', null]);
        expect(rows.every((r) => r.action.label.text === 'Select')).toBe(true);
        // gold tier vs gray tier use different colours
        expect(rows[0].glyph.style.color).not.toBe(rows[1].glyph.style.color);
    });

    it('sends the matching command per kind (quest id 0 is a real id)', () => {
        t.state.gossip.setData({ npcId: -5, npcName: 'Elder', greetingText: '', options: OPTIONS });
        for (const row of rowsOf(panel('gossip'))) tap(t, row.action);
        expect(t.commands.of('talkToNpc')).toEqual([[-5, 4], [-5, 0]]);
        expect(t.commands.of('openShop')).toEqual([[-5]]);
    });

    it('a Craft row opens the crafting window of that NPC', () => {
        t.state.gossip.setData({ npcId: -5, npcName: 'Smith', greetingText: '', options: [...OPTIONS, { kind: 'Craft', name: 'Craft items', indicator: null }] });
        const rows = rowsOf(panel('gossip'));
        expect(rows.map((r) => r.label.text)).toEqual(['Keltir Hunt', 'Old Debts', 'Browse wares', 'Craft items']);
        tap(t, rows[3].action);
        expect(t.commands.of('openCraft')).toEqual([[-5]]);
    });

    it('hides rows whose kind this client does not know', () => {
        const withMystery = [...OPTIONS, { kind: 'Mystery', name: 'Who knows' }];
        t.state.gossip.setData({ npcId: -5, npcName: 'Smith', greetingText: '', options: withMystery });
        expect(rowsOf(panel('gossip')).map((r) => r.label.text)).toEqual(['Keltir Hunt', 'Old Debts', 'Browse wares']);
        // a menu of only unknown kinds reads as empty rather than showing dead rows
        t.state.gossip.setData({ npcId: -5, npcName: 'Smith', greetingText: '', options: [{ kind: 'Mystery', name: 'Who knows' }] });
        expect(rowsOf(panel('gossip'))).toEqual([]);
        expect(labels(panel('gossip'))).toContain('They have nothing to say to you');
    });

    describe('skips the menu when there is only one thing to do', () => {
        const open = (options) => t.state.gossip.setData({ npcId: -5, npcName: 'Hale', greetingText: 'Hm.', options });

        it('a lone quest available now opens its dialogue straight away', () => {
            open([{ kind: 'Quest', name: 'Gear', questId: 31, indicator: 'GoldExclamation' }]);
            expect(win('gossip').isOpen()).toBe(false);
            expect(t.commands.of('talkToNpc')).toEqual([[-5, 31]]);
        });

        it('a quest ready to hand in opens first, whatever else the NPC offers', () => {
            open([{ kind: 'Quest', name: 'Gear', questId: 31, indicator: 'GoldExclamation' },
                { kind: 'Quest', name: 'Rats', questId: 1, indicator: 'GoldQuestion' },
                { kind: 'Merchant', name: 'Shop', indicator: null }]);
            expect(win('gossip').isOpen()).toBe(false);
            expect(t.commands.of('talkToNpc')).toEqual([[-5, 1]]);
        });

        it('quests not open to you yet (gray) do not stop a lone available quest from opening', () => {
            open([{ kind: 'Quest', name: 'Gear', questId: 31, indicator: 'GoldExclamation' }, { kind: 'Quest', name: 'Later', questId: 9, indicator: 'GrayExclamation' }]);
            expect(t.commands.of('talkToNpc')).toEqual([[-5, 31]]);
        });

        it('still shows the menu with a shop, with several open quests, or with only gray ones', () => {
            open([{ kind: 'Quest', name: 'Gear', questId: 31, indicator: 'GoldExclamation' }, { kind: 'Merchant', name: 'Shop', indicator: null }]);
            expect(win('gossip').isOpen()).toBe(true);
            open([{ kind: 'Quest', name: 'A', questId: 1, indicator: 'GoldExclamation' }, { kind: 'Quest', name: 'B', questId: 2, indicator: 'GoldExclamation' }]);
            expect(win('gossip').isOpen()).toBe(true);
            open([{ kind: 'Quest', name: 'Later', questId: 9, indicator: 'GrayExclamation' }]);
            expect(win('gossip').isOpen()).toBe(true);
            expect(t.commands.of('talkToNpc')).toEqual([]);
        });
    });

    it('has a fallback for no options and closes with the model', () => {
        t.state.gossip.setData({ npcId: -5, npcName: '', greetingText: '', options: [] });
        expect(labelWith(panel('gossip'), 'NPC')).toBeTruthy();
        expect(labels(panel('gossip'))).toContain('They have nothing to say to you');
        t.state.gossip.clear();
        expect(win('gossip').isOpen()).toBe(false);
    });
});

describe('quest dialogue window', () => {
    const OFFER = { questId: 9, name: 'Keltir Hunt', description: 'Thin the pack.', text: 'They came at dusk.', minLevel: 3, meetsLevel: true,
        objectiveKind: 'Kill', objectiveTargetName: 'Keltir', rewardGold: 20, rewardExp: 50, rewardItemName: 'Pelt', rewardItemCount: 2 };
    const ACTIVE = { questId: 9, name: 'Keltir Hunt', description: 'Keep going.', objectiveKind: 'Kill', objectiveTargetName: 'Keltir', progress: 1, target: 3, readyToTurnIn: false, rewardGold: 20 };
    const p = () => panel('questDialogue');

    it('shows an offer: name, objective, flavor, description, reward, Accept', () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [OFFER], active: [] });
        expect(win('questDialogue').isOpen()).toBe(true);
        for (const str of ['Hunter', 'Keltir Hunt', 'Kill: Keltir', 'They came at dusk.', 'Thin the pack.', 'Reward: 50 exp, 20 gold, Pelt x2']) expect(labelWith(p(), str), str).toBeTruthy();
        expect(findAll(p(), (w) => w instanceof Bar)).toHaveLength(0); // no progress for an offer
        expect(buttonWith(p(), 'Abandon')).toBe(null);
        tap(t, buttonWith(p(), 'Accept'));
        expect(t.commands.of('acceptQuest')).toEqual([[-6, 9]]);
    });

    it('disables Accept below the level requirement', () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, meetsLevel: false, minLevel: 5 }], active: [] });
        const accept = buttonWith(p(), 'Requires level 5');
        expect(accept.enabled).toBe(false);
        tap(t, accept);
        expect(t.commands.of('acceptQuest')).toEqual([]);
    });

    it('shows progress for an accepted quest: a disabled In progress until ready, then the Complete Quest completion view', () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [ACTIVE] });
        expect(labelWith(p(), '1/3')).toBeTruthy();
        expect(findAll(p(), (w) => w instanceof Bar)).toHaveLength(1);
        expect(buttonWith(p(), 'In progress').enabled).toBe(false);
        expect(buttonWith(p(), 'Abandon')).toBeTruthy();
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [{ ...ACTIVE, progress: 3, readyToTurnIn: true }] });
        const turnIn = buttonWith(p(), 'Complete Quest');
        expect(turnIn.enabled).toBe(true);
        expect(buttonWith(p(), 'Abandon')).toBe(null); // the completion view has no Abandon
        tap(t, turnIn);
        expect(t.commands.of('turnInQuest')).toEqual([[-6, 9]]);
    });

    it('completion view: the finisher completionText replaces the objective, description and progress', () => {
        const ready = { ...ACTIVE, progress: 3, readyToTurnIn: true, completionText: 'Thank you, this saves the garden.' };
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [ready] });
        expect(labelWith(p(), 'Thank you, this saves the garden.')).toBeTruthy();
        expect(labelWith(p(), 'Kill: Keltir')).toBe(null);
        expect(labelWith(p(), 'Keep going.')).toBe(null);
        expect(findAll(p(), (w) => w instanceof Bar)).toHaveLength(0);
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [{ ...ready, completionText: undefined }] });
        expect(buttonWith(p(), 'Complete Quest')).toBeTruthy(); // no prose block when the text is absent
    });

    it('names a different finisher: Hand in to (offer) and Report to (in progress)', () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, turnInNpcName: 'Weaver Edda' }], active: [] });
        expect(labelWith(p(), 'Hand in to Weaver Edda')).toBeTruthy();
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, turnInNpcName: 'Hunter' }], active: [] });
        expect(labelWith(p(), 'Hand in to Hunter')).toBe(null); // the finisher is this very NPC
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [{ ...ACTIVE, turnInNpcName: 'Weaver Edda' }] });
        expect(labelWith(p(), 'Report to Weaver Edda')).toBeTruthy();
    });

    it('a quest with no objective shows no objective line and no progress bar', () => {
        const none = { ...OFFER, objectiveKind: 'None', objectiveTargetName: '', turnInNpcName: 'Weaver Edda' };
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [none], active: [] });
        expect(labels(p()).some((l) => l.startsWith('Kill'))).toBe(false);
        expect(findAll(p(), (w) => w instanceof Bar)).toHaveLength(0);
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [{ ...none, progress: 0, target: 0, readyToTurnIn: false }] });
        expect(labelWith(p(), '0/0')).toBe(null);
        expect(findAll(p(), (w) => w instanceof Bar)).toHaveLength(0);
    });

    it('NpcDialogueClose closes the window only for the NPC it names', () => {
        const w = win('questDialogue');
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [OFFER], active: [] });
        expect(t.state.quest.closeDialogueOf(-7)).toBe(false);
        expect(w.isOpen()).toBe(true);
        expect(t.state.quest.closeDialogueOf(-6)).toBe(true);
        expect(w.isOpen()).toBe(false);
    });

    it('closes when there are two quests or none, and when the dialogue clears', () => {
        const w = win('questDialogue');
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [OFFER], active: [] });
        expect(w.isOpen()).toBe(true);
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [OFFER], active: [ACTIVE] });
        expect(w.isOpen()).toBe(false);
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [OFFER], active: [] });
        expect(w.isOpen()).toBe(true);
        t.state.quest.clearDialogue();
        expect(w.isOpen()).toBe(false);
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [] });
        expect(w.isOpen()).toBe(false);
    });

    it('asks before abandoning and sends CancelQuest only on yes', async () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [ACTIVE] });
        tap(t, buttonWith(p(), 'Abandon'));
        expect(t.windows.confirm.isOpen()).toBe(true);
        expect(labelWith(t.windows.confirm.panel, 'Abandon quest "Keltir Hunt"? Progress will be lost.')).toBeTruthy();
        t.windows.confirm.close();
        await flush();
        expect(t.commands.of('cancelQuest')).toEqual([]);
        tap(t, buttonWith(p(), 'Abandon'));
        tap(t, buttonWith(t.windows.confirm.panel, 'Abandon'));
        await flush();
        expect(t.commands.of('cancelQuest')).toEqual([[9]]);
        expect(win('questDialogue').isOpen()).toBe(true); // the window stays; the server answers
    });

    it('fetches the scene art from the static host, shows it once it arrives and frees it on close', async () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, imageLink: '/art-cache/q9.png' }], active: [] });
        expect(imageLoads).toEqual(['/art-cache/q9.png']);
        expect(find(p(), (w) => w instanceof SceneImage)).toBe(null);
        imageResolve({ width: 640, height: 360 });
        await flush();
        const image = find(p(), (w) => w instanceof SceneImage);
        expect(image).toBeTruthy();
        expect(image.h).toBeGreaterThan(0);
        expect(image.h).toBeLessThanOrEqual(200);
        const frame = [...t.frames.keys()].find((k) => k.startsWith('qscene:'));
        expect(frame).toBeTruthy();
        // A rebuild of the same quest does not fetch again.
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, imageLink: '/art-cache/q9.png' }], active: [] });
        expect(imageLoads).toHaveLength(1);
        win('questDialogue').close();
        expect(t.unregistered).toContain(frame);
    });

    it('ignores art that arrives after the window closed, and survives a failed fetch', async () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, imageLink: '/art-cache/q9.png' }], active: [] });
        win('questDialogue').close();
        let closed = false;
        imageResolve({ width: 10, height: 10, close: () => { closed = true; } });
        await flush();
        expect(closed).toBe(true);
        expect([...t.frames.keys()].some((k) => k.startsWith('qscene:'))).toBe(false);
    });

    it('pins the action button under a scrolling story on a short screen', () => {
        t.resize(812, 300, 1);
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, description: 'A very long story. '.repeat(60) }], active: [] });
        const body = win('questDialogue').content;
        expect(body.children.some((c) => c.scrollable)).toBe(true);
        const accept = buttonWith(p(), 'Accept');
        t.gui.flush();
        const g = { x: 0, y: 0 };
        accept.globalPos(g);
        expect(g.y + accept.h).toBeLessThanOrEqual(300);
        tap(t, accept);
        expect(t.commands.of('acceptQuest')).toEqual([[-6, 9]]);
    });
});

describe('quest dialogue window, opened for an auto quest (no NPC)', () => {
    const AUTO = { questId: 90, name: 'Устал, пойду доложусь', description: 'Доложиться констеблю Хейлу на Дозорном посту.', text: 'Уф, руки гудят, а крапива всё не кончается.',
        minLevel: 2, meetsLevel: true, objectiveKind: 'None', objectiveTargetName: '', turnInNpcName: 'Констебль Хейл', rewardGold: 5, rewardExp: 20, repeatable: false };
    const p = () => panel('questDialogue');
    const offers = (...quests) => t.state.quest.setAutoOffers({ quests });
    const open = (id = 90) => t.hudEvents.emit('openAutoQuest', id);

    it('a tap on the HUD row (openAutoQuest) opens the offer: title, name, text, description, hand-in line, reward and Accept', () => {
        offers(AUTO);
        open();
        expect(win('questDialogue').isOpen()).toBe(true);
        expect(win('questDialogue').panel).toBe(p());
        for (const str of ['Новое задание', 'Устал, пойду доложусь', 'Уф, руки гудят, а крапива всё не кончается.', 'Доложиться констеблю Хейлу на Дозорном посту.',
            'Hand in to Констебль Хейл', 'Reward: 20 exp, 5 gold']) expect(labelWith(p(), str), str).toBeTruthy();
        expect(findAll(p(), (w) => w instanceof Bar)).toHaveLength(0);
        expect(buttonWith(p(), 'Abandon')).toBe(null);
        expect(buttonWith(p(), 'Accept').enabled).toBe(true);
    });

    it('Accept sends AcceptAutoQuest with the quest id and no NPC', () => {
        offers(AUTO);
        open();
        tap(t, buttonWith(p(), 'Accept'));
        expect(t.commands.of('acceptAutoQuest')).toEqual([[90]]);
        expect(t.commands.of('acceptQuest')).toEqual([]);
        expect(win('questDialogue').isOpen()).toBe(true); // it stays up until the server's reply drops the quest from the offers
    });

    it('closes the moment the offer list no longer holds the quest (the server accepted it) and the row is gone', () => {
        offers(AUTO);
        open();
        tap(t, buttonWith(p(), 'Accept'));
        t.state.quest.setLog({ quests: [{ questId: 90, name: AUTO.name, state: 'Active', objectiveKind: 'None', readyToTurnIn: true }] });
        expect(win('questDialogue').isOpen()).toBe(true);
        offers();
        expect(win('questDialogue').isOpen()).toBe(false);
    });

    it('another quest leaving the list keeps it open; a fresh entry of the same quest refreshes it in place', () => {
        offers(AUTO, { ...AUTO, questId: 91, name: 'Second' });
        open();
        offers(AUTO);
        expect(win('questDialogue').isOpen()).toBe(true);
        offers({ ...AUTO, description: 'A new line.' });
        expect(labelWith(p(), 'A new line.')).toBeTruthy();
        expect(labelWith(p(), AUTO.description)).toBe(null);
    });

    it('a level the hero does not meet keeps Accept off and sends nothing', () => {
        offers({ ...AUTO, meetsLevel: false, minLevel: 4 });
        open();
        const accept = buttonWith(p(), 'Requires level 4');
        expect(accept.enabled).toBe(false);
        tap(t, accept);
        expect(t.commands.of('acceptAutoQuest')).toEqual([]);
    });

    it('opens nothing for a quest that is not on offer, and does not touch an open window', () => {
        open(90);
        expect(win('questDialogue').isOpen()).toBe(false);
        offers(AUTO);
        open();
        open(77);
        expect(win('questDialogue').isOpen()).toBe(true);
        expect(labelWith(p(), 'Устал, пойду доложусь')).toBeTruthy();
    });

    it('an NPC dialogue that clears does not close it, and an NPC dialogue after it takes the window back with the NPC as the title', () => {
        offers(AUTO);
        open();
        t.state.quest.clearDialogue();
        expect(win('questDialogue').isOpen()).toBe(true);
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ questId: 9, name: 'Keltir Hunt', meetsLevel: true }], active: [] });
        expect(labelWith(p(), 'Hunter')).toBeTruthy();
        expect(labelWith(p(), 'Новое задание')).toBe(null);
        tap(t, buttonWith(p(), 'Accept'));
        expect(t.commands.of('acceptQuest')).toEqual([[-6, 9]]);
        expect(t.commands.of('acceptAutoQuest')).toEqual([]);
    });

    it('shows the picture link like an NPC offer: fetched once, shown when it arrives, freed on close', async () => {
        offers({ ...AUTO, imageLink: '/art-cache/q90.png' });
        open();
        expect(imageLoads).toEqual(['/art-cache/q90.png']);
        imageResolve({ width: 640, height: 360 });
        await flush();
        expect(find(p(), (w) => w instanceof SceneImage)).toBeTruthy();
        const frame = [...t.frames.keys()].find((k) => k.startsWith('qscene:'));
        expect(frame).toBeTruthy();
        win('questDialogue').close();
        expect(t.unregistered).toContain(frame);
    });

    it('closes with the session reset, like every window', () => {
        offers(AUTO);
        open();
        t.state.emit('reset_done');
        expect(win('questDialogue').isOpen()).toBe(false);
    });
});

describe('quest log window', () => {
    const LOG = [
        { questId: 1, name: 'Wolves', state: 'Active', progress: 2, target: 5, objectiveKind: 'Kill', objectiveTargetName: 'Wolf', description: 'Cull them.' },
        { questId: 2, name: 'Greetings', state: 'Completed', progress: 1, target: 1, description: 'Said hello.' },
    ];
    const p = () => panel('questLog');

    it('says "No quests" when empty', () => {
        t.hudEvents.emit('openWindow', 'quests');
        expect(labels(p())).toContain('No quests');
    });

    it('renders a card per quest with status, objective and Abandon for active ones only', () => {
        t.state.quest.setLog({ quests: LOG });
        t.hudEvents.emit('openWindow', 'quests');
        expect(labels(p())).toEqual(expect.arrayContaining(['Wolves — 2/5', 'Kill: Wolf', 'Cull them.', 'Greetings — completed', 'Said hello.']));
        expect(findAll(p(), (w) => w instanceof Bar)).toHaveLength(2);
        expect(findAll(p(), (w) => w.label && w.label.text === 'Abandon')).toHaveLength(1);
    });

    it('refreshes while open when the log changes and abandons through the confirm prompt', async () => {
        t.hudEvents.emit('openWindow', 'quests');
        t.state.quest.setLog({ quests: LOG });
        expect(labelWith(p(), 'Wolves — 2/5')).toBeTruthy();
        tap(t, buttonWith(p(), 'Abandon'));
        tap(t, buttonWith(t.windows.confirm.panel, 'Abandon'));
        await flush();
        expect(t.commands.of('cancelQuest')).toEqual([[1]]);
    });

    it('leaves Escape to the confirm prompt while it is asking', async () => {
        t.state.quest.setLog({ quests: LOG });
        t.hudEvents.emit('openWindow', 'quests');
        tap(t, buttonWith(p(), 'Abandon'));
        expect(t.windows.confirm.isOpen()).toBe(true);
        t.doc.dispatch('keydown', { key: 'Escape' });
        expect(win('questLog').isOpen()).toBe(true); // only the prompt closed
        expect(t.windows.confirm.isOpen()).toBe(false);
        await flush();
        expect(t.commands.of('cancelQuest')).toEqual([]);
        t.doc.dispatch('keydown', { key: 'Escape' });
        expect(win('questLog').isOpen()).toBe(false);
    });

    it('scrolls a long log inside the window', () => {
        const many = Array.from({ length: 12 }, (_, i) => ({ questId: i, name: `Quest ${i}`, state: 'Active', progress: i, target: 12, description: 'Something to do. '.repeat(4) }));
        t.state.quest.setLog({ quests: many });
        t.hudEvents.emit('openWindow', 'quests');
        const sv = win('questLog').scrollView;
        expect(sv).toBeTruthy();
        expect(sv.maxOffset).toBeGreaterThan(0);
    });
});

describe('confirm prompt', () => {
    const ask = (text = 'Sure?', ok = 'Yes') => t.windows.confirm.ask(text, ok);

    it('answers true on OK and false on Cancel', async () => {
        let answer = ask();
        expect(t.windows.confirm.isOpen()).toBe(true);
        tap(t, buttonWith(t.windows.confirm.panel, 'Yes'));
        expect(await answer).toBe(true);
        expect(t.windows.confirm.isOpen()).toBe(false);
        expect(t.gui.modal.isOpen).toBe(false);
        answer = ask();
        tap(t, buttonWith(t.windows.confirm.panel, 'Cancel'));
        expect(await answer).toBe(false);
    });

    it('answers false on a tap outside and on Escape', async () => {
        let answer = ask();
        tapAt(t, 3, 3);
        expect(await answer).toBe(false);
        answer = ask();
        t.doc.dispatch('keydown', { key: 'Escape' });
        expect(await answer).toBe(false);
        expect(t.gui.modal.isOpen).toBe(false);
    });

    it('answers the old question with false when asked again, and closes with the windows', async () => {
        const first = ask('one');
        const second = ask('two');
        expect(await first).toBe(false);
        expect(t.windows.confirm.isOpen()).toBe(true);
        expect(t.gui.modal.count).toBe(1);
        t.state.closeWindows();
        expect(await second).toBe(false);
        expect(t.gui.modal.isOpen).toBe(false);
    });
});
