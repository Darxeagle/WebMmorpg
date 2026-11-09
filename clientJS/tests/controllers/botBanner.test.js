// The bot banner's brain (DECISIONS.md D6): visibility timing, the 30 s poll, Telegram's `activated` event, the allow / open-bot buttons, "gone for good".
import { describe, it, expect, beforeEach } from 'vitest';
import { BotBannerController, QUIET_AFTER_ANSWER_MS, SEEN_KEY } from '../../src/app/controllers/botBannerController.js';
import { createControllers } from '../../src/app/controllers/index.js';
import { GameState } from '../../src/model/gameState.js';
import { BotReachabilityModel } from '../../src/model/botReachability.js';
import { POLL_MS } from '../../src/logic/botBanner.js';
import botBannerData from '../../src/data/botBanner.json';

const START = 'https://t.me/webrpg_bot?start=game';
const MIN = 60000;
const DATA = {
    banner: ['text zero', 'text one bold'], // the generated copy holds plain text
    bannerQuest: ['Allow the bot to send messages'],
    buttons: { allow: 'Allow', openBot: 'Open bot' },
    rules: { afterMinutes: 5, afterFirstLevelUp: true },
};

function makeAccess(over = {}) {
    const calls = { popups: [], opened: [], activated: [], off: 0 };
    const access = {
        calls,
        inTelegram: () => true,
        userId: () => '301',
        allowsWriteToPm: () => false,
        canRequestWriteAccess: () => true,
        requestWriteAccess: (cb) => { calls.popups.push(cb); },
        openBot: (url) => { calls.opened.push(url); },
        onActivated: (fn) => { calls.activated.push(fn); return () => { calls.off++; }; },
        ...over,
    };
    return access;
}

let state;
let bot;
let sent;
let commands;

function make({ access = makeAccess(), data = DATA, inGame = true, storage = null } = {}) {
    if (inGame) state.beginSession(1);
    const c = new BotBannerController({ state, bot, commands, access, data, storage });
    let changes = 0;
    c.on('changed', () => { changes++; });
    return { c, access, changes: () => changes };
}

/** Plays `ms` of in-game time in 100 ms frames. */
function play(c, ms, frame = 100) {
    for (let t = 0; t < ms; t += frame) c.update(Math.min(frame, ms - t));
}

beforeEach(() => {
    state = new GameState();
    bot = new BotReachabilityModel();
    bot.applyAuth({ success: true, botReachable: false, botStartUrl: START });
    sent = [];
    commands = {
        requestBotReachability: () => { sent.push(['RequestBotReachability']); return true; },
        reportWriteAccess: (allowed) => { sent.push(['ReportWriteAccess', allowed]); return true; },
    };
});

describe('when the strip shows', () => {
    it('not at the start, but after 5 minutes of play', () => {
        const { c, changes } = make();
        expect(c.view().show).toBe(false);
        play(c, 4 * MIN + 59000);
        expect(c.view().show).toBe(false);
        expect(changes()).toBe(0);
        play(c, 1000);
        expect(c.view().show).toBe(true);
        expect(changes()).toBe(1);
    });

    it('the play clock runs only while a character is in the world', () => {
        const { c } = make({ inGame: false });
        play(c, 10 * MIN);
        expect(c.view().show).toBe(false);
        state.beginSession(1);
        play(c, 4 * MIN);
        expect(c.view().show).toBe(false);
        play(c, 1 * MIN);
        expect(c.view().show).toBe(true);
    });

    it('the first level-up shows it at once', () => {
        const { c, changes } = make();
        play(c, 30000);
        expect(c.view().show).toBe(false);
        state.selfPlayer.emit('level_up', 2);
        expect(c.view().show).toBe(true);
        expect(changes()).toBe(1);
    });

    it('a level-up of a character entered later still counts', () => {
        const { c } = make();
        state.beginSession(2); // another character: a new PlayerModel
        state.selfPlayer.emit('level_up', 2);
        expect(c.view().show).toBe(true);
    });

    it('a controller built while a character is already in the world watches that player', () => {
        state.beginSession(1);
        const { c } = make({ inGame: false });
        state.selfPlayer.emit('level_up', 2);
        expect(c.view().show).toBe(true);
    });

    it('never shows outside Telegram', () => {
        const { c } = make({ access: makeAccess({ inTelegram: () => false }) });
        state.selfPlayer.emit('level_up', 2);
        play(c, 10 * MIN);
        expect(c.view().show).toBe(false);
    });

    it('never shows while the server has not said false (unknown, null)', () => {
        bot.reset();
        const { c } = make();
        state.selfPlayer.emit('level_up', 2);
        play(c, 10 * MIN);
        expect(c.view().show).toBe(false);
        bot.applyAuth({ success: true, botReachable: false, botStartUrl: START });
        expect(c.view().show).toBe(true); // the model's change refreshes the view
    });

    it('is gone for good once the server says reachable, even if a later answer says false', () => {
        const { c, changes } = make();
        state.selfPlayer.emit('level_up', 2);
        expect(c.view().show).toBe(true);
        bot.applyReachability({ reachable: true });
        expect(c.view().show).toBe(false);
        expect(changes()).toBe(2);
        bot.applyReachability({ reachable: false });
        play(c, 10 * MIN);
        expect(c.view().show).toBe(false);
    });

    it('a controller built after the server already said reachable never shows it', () => {
        bot.applyReachability({ reachable: true });
        const { c } = make();
        state.selfPlayer.emit('level_up', 2);
        bot.applyReachability({ reachable: false });
        expect(c.view().show).toBe(false);
    });
});

describe('what the strip says', () => {
    it('picks the text by the user id and strips the HTML, labels come from the data', () => {
        const { c } = make({ access: makeAccess({ userId: () => '301' }) });
        state.selfPlayer.emit('level_up', 2);
        expect(c.view()).toEqual({ show: true, allow: true, openBot: true, text: 'text one bold', allowLabel: 'Allow', openBotLabel: 'Open bot' });
        const other = make({ access: makeAccess({ userId: () => '300' }) });
        expect(other.c.view().text).toBe('text zero');
    });

    it('the generated copy of the designer\'s data works as controller data', () => {
        const { c } = make({ data: botBannerData });
        state.selfPlayer.emit('level_up', 2);
        const v = c.view();
        expect(v.show).toBe(true);
        expect(v.text).not.toBe('');
        expect(v.allowLabel).toBe(botBannerData.buttons.allow);
        expect(v.openBotLabel).toBe(botBannerData.buttons.openBot);
    });
});

describe('the reachability poll', () => {
    it('asks every 30 s of play while the strip is up, not before', () => {
        const { c } = make();
        state.selfPlayer.emit('level_up', 2);
        play(c, POLL_MS - 100);
        expect(sent).toEqual([]);
        play(c, 100);
        expect(sent).toEqual([['RequestBotReachability']]);
        play(c, POLL_MS);
        expect(sent).toHaveLength(2);
        play(c, POLL_MS * 3);
        expect(sent).toHaveLength(5);
    });

    it('does not ask while the strip is hidden', () => {
        const { c } = make();
        play(c, 4 * MIN);
        expect(sent).toEqual([]);
    });

    it('stops asking once the bot is reachable', () => {
        const { c } = make();
        state.selfPlayer.emit('level_up', 2);
        play(c, POLL_MS);
        expect(sent).toHaveLength(1);
        bot.applyReachability({ reachable: true });
        play(c, POLL_MS * 4);
        expect(sent).toHaveLength(1);
    });

    it('a stalled frame is one tick of the clock, not a burst of packets', () => {
        const { c } = make();
        c.update(10 * MIN); // the strip appears; the cadence starts now
        expect(c.view().show).toBe(true);
        expect(sent).toHaveLength(0);
        c.update(10 * MIN);
        expect(sent).toHaveLength(1);
    });

    it('Telegram\'s activated event asks at once while the strip is up', () => {
        const { c, access } = make();
        expect(access.calls.activated).toHaveLength(1);
        access.calls.activated[0]();
        expect(sent).toEqual([]); // not shown yet
        state.selfPlayer.emit('level_up', 2);
        access.calls.activated[0]();
        expect(sent).toEqual([['RequestBotReachability']]);
        play(c, POLL_MS - 100); // the poll cadence restarted with that ask
        expect(sent).toHaveLength(1);
    });

    it('listens for activated only inside Telegram', () => {
        const { access } = make({ access: makeAccess({ inTelegram: () => false }) });
        expect(access.calls.activated).toHaveLength(0);
    });
});

describe('the buttons', () => {
    function shown(over = {}) {
        const made = make(over);
        state.selfPlayer.emit('level_up', 2);
        return made;
    }

    it('allow opens Telegram\'s popup once, then reports the answer and the model remembers it', () => {
        const { c, access } = shown();
        c.requestAllow();
        c.requestAllow(); // a second tap while the popup is open does nothing
        expect(access.calls.popups).toHaveLength(1);
        access.calls.popups[0](true);
        expect(sent).toEqual([['ReportWriteAccess', true]]);
        expect(bot.allowAnswer).toBe(true);
        expect(c.view().show).toBe(false); // a button was pressed: the strip is gone for good...
        expect(c.quest().show).toBe(true); // ...and the prompt lives on as the quest entry (the Start link is still there)
    });

    it('declining reports allowed=false and hides the allow button for the page life', () => {
        const { c, access } = shown();
        c.requestAllow();
        access.calls.popups[0](false);
        expect(sent).toEqual([['ReportWriteAccess', false]]);
        expect(bot.allowAnswer).toBe(false);
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(true);
        c.requestAllow(); // the popup was answered in this page life: asking again is pointless
        expect(access.calls.popups).toHaveLength(1);
    });

    it('allow is not offered when the launch data already says allowed, or the client is too old', () => {
        for (const over of [{ allowsWriteToPm: () => true }, { canRequestWriteAccess: () => false }]) {
            const { c, access } = shown({ access: makeAccess(over) });
            expect(c.view()).toMatchObject({ show: true, allow: false, openBot: true });
            c.requestAllow();
            expect(access.calls.popups).toHaveLength(0);
        }
    });

    it('open bot opens the Start link, and exists only when there is one', () => {
        const { c, access } = shown();
        c.openBot();
        expect(access.calls.opened).toEqual([START]);
        bot.applyAuth({ success: true, botReachable: false }); // no link now
        expect(c.quest().show).toBe(true); // the popup can still be asked
        c.openBot();
        expect(access.calls.opened).toHaveLength(1);
    });

    it('after the popup is answered the strip is gone, and the quest entry stays: the popup can be asked again, no chat link needed', () => {
        const { c, access } = shown();
        bot.applyAuth({ success: true, botReachable: false }); // no chat link
        c.requestAllow();
        access.calls.popups[0](false);
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(true);
    });

    it('the buttons do nothing while the strip is hidden', () => {
        const { c, access } = make();
        c.requestAllow();
        c.openBot();
        expect(access.calls.popups).toHaveLength(0);
        expect(access.calls.opened).toHaveLength(0);
    });
});

describe('dispose and createControllers', () => {
    it('dispose drops every subscription', () => {
        const { c, access, changes } = make();
        c.dispose();
        expect(access.calls.off).toBe(1);
        state.selfPlayer.emit('level_up', 2);
        bot.applyAuth({ success: true, botReachable: true });
        expect(changes()).toBe(0);
    });

    it('createControllers drives it from update(dtMs) and exposes it', () => {
        state.beginSession(1);
        const botBanner = new BotBannerController({ state, bot, commands, access: makeAccess(), data: DATA });
        const clock = { now: () => 1000 };
        const controllers = createControllers({ state, commands: {}, clock, botBanner });
        expect(controllers.botBanner).toBe(botBanner);
        controllers.update(5 * MIN, 1000);
        expect(botBanner.view().show).toBe(true);
        controllers.dispose();
    });

    it('createControllers works without one', () => {
        const controllers = createControllers({ state, commands: {}, clock: { now: () => 1 } });
        expect(controllers.botBanner).toBe(null);
        controllers.update(16, 1);
        controllers.dispose();
    });
});

describe('after a button: the quest entry', () => {
    function fakeStorage(initial = {}) {
        const data = { ...initial };
        const writes = [];
        return { data, writes, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { writes.push([k, v]); data[k] = v; } };
    }
    /** A launch where the strip is up (a level-up) and the quest entry is not. */
    function stripUp(over = {}) {
        const made = make(over);
        state.selfPlayer.emit('level_up', 2);
        expect(made.c.view().show).toBe(true);
        expect(made.c.quest().show).toBe(false);
        return made;
    }

    it('pressing "allow" takes the strip away at once and puts the quest entry in its place, with the owner\'s text', () => {
        const { c, changes } = stripUp();
        const before = changes();
        c.requestAllow();
        expect(c.view().show).toBe(false);
        expect(c.quest()).toEqual({ show: true, text: 'Allow the bot to send messages' });
        expect(changes()).toBeGreaterThan(before);
    });

    it('pressing "open bot" does the same', () => {
        const { c, access } = stripUp();
        c.openBot();
        expect(access.calls.opened).toEqual([START]);
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(true);
    });

    it('a button that does nothing (no popup possible) does not count as a press', () => {
        const access = makeAccess({ allowsWriteToPm: () => true });
        bot.applyAuth({ success: true, botReachable: false }); // no Start link either: the strip has no button at all
        const { c } = make({ access });
        state.selfPlayer.emit('level_up', 2);
        c.requestAllow();
        c.openBot();
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(false);
    });

    it('a tap on the quest entry ALWAYS asks Telegram\'s popup, also after it was answered, and never opens the chat', () => {
        const { c, access } = stripUp();
        c.openBot(); // pressed (the strip's own press opened the chat once); the popup was never asked
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(1);
        access.calls.popups[0](false); // the player says no
        expect(sent).toEqual([['ReportWriteAccess', false]]);
        expect(c.quest().show).toBe(true); // it hangs on
        play(c, QUIET_AFTER_ANSWER_MS + 100); // a deliberate second tap comes later than the guard
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(2); // asked again
        access.calls.popups[1](false);
        play(c, QUIET_AFTER_ANSWER_MS + 100);
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(3);
        expect(access.calls.opened).toEqual([START]); // only the strip's own press ever opened the chat
    });

    it('a tap right after the popup was answered is ignored: the owner\'s "do not allow" was followed at once by another action', () => {
        const { c, access } = stripUp();
        c.openBot(); // pressed; the chat opened once
        c.activateQuest();
        access.calls.popups[0](false);
        c.activateQuest(); // the second touch event the native popup leaves behind
        play(c, QUIET_AFTER_ANSWER_MS - 100);
        c.activateQuest(); // still inside the guard
        expect(access.calls.popups).toHaveLength(1); // no second popup
        expect(access.calls.opened).toEqual([START]); // and nothing opened by the stray taps
        play(c, 200);
        c.activateQuest(); // past it: an intentional tap works again
        expect(access.calls.popups).toHaveLength(2);
        expect(access.calls.opened).toEqual([START]);
    });

    it('a client too old for the popup gets the chat link from the quest entry instead (the only thing it can do)', () => {
        const access = makeAccess({ canRequestWriteAccess: () => false });
        const { c } = make({ access });
        state.selfPlayer.emit('level_up', 2);
        expect(c.view()).toMatchObject({ show: true, allow: false, openBot: true }); // the strip has only the chat button
        c.openBot();
        expect(c.quest().show).toBe(true);
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(0);
        expect(access.calls.opened).toEqual([START, START]);
    });

    it('with neither the popup nor a chat link there is nothing to tap: no strip, no entry', () => {
        const access = makeAccess({ canRequestWriteAccess: () => false });
        bot.applyAuth({ success: true, botReachable: false }); // no chat link
        const { c } = make({ access });
        state.selfPlayer.emit('level_up', 2);
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(false);
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(0);
        expect(access.calls.opened).toHaveLength(0);
    });

    it('the entry also asks when the launch data already says "allowed" but the server still says the bot cannot write', () => {
        const access = makeAccess({ allowsWriteToPm: () => true });
        const { c } = make({ access });
        state.selfPlayer.emit('level_up', 2);
        c.openBot(); // the strip has only the chat button here
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(1);
    });

    it('a tap while the popup is still open does nothing', () => {
        const { c, access } = stripUp();
        c.openBot();
        c.activateQuest();
        c.activateQuest();
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(1);
        expect(access.calls.opened).toEqual([START]); // only the strip's own press opened it
    });

    it('a tap on the quest entry does nothing while it is not shown', () => {
        const { c, access } = make();
        c.activateQuest();
        expect(access.calls.popups).toHaveLength(0);
        expect(access.calls.opened).toHaveLength(0);
    });

    it('it goes for good when the server says the bot can write', () => {
        const { c } = stripUp();
        c.requestAllow();
        bot.applyReachability({ reachable: true });
        expect(c.quest().show).toBe(false);
        expect(c.view().show).toBe(false);
        bot.applyReachability({ reachable: false }); // a stale answer must not bring it back
        expect(c.quest().show).toBe(false);
    });

    it('no text in the data means no quest entry (never an empty row)', () => {
        const { c } = stripUp({ data: { ...DATA, bannerQuest: undefined } });
        c.requestAllow();
        expect(c.quest().show).toBe(false);
    });

    it('the reachability poll keeps running while the quest entry hangs there, and Telegram\'s activated event polls at once', () => {
        const { c, access } = stripUp();
        c.requestAllow();
        sent.length = 0;
        play(c, POLL_MS - 100);
        expect(sent).toEqual([]);
        play(c, 200);
        expect(sent).toEqual([['RequestBotReachability']]);
        access.calls.activated[0]();
        expect(sent).toEqual([['RequestBotReachability'], ['RequestBotReachability']]);
    });

    it('the press is NOT remembered: pressing writes nothing to the storage', () => {
        const storage = fakeStorage();
        const { c } = stripUp({ storage });
        const writesBefore = storage.writes.length; // only the "strip was shown" flag so far
        c.requestAllow();
        c.openBot();
        expect(storage.writes).toHaveLength(writesBefore);
        expect(Object.keys(storage.data).every((k) => k.startsWith(SEEN_KEY))).toBe(true);
    });

    it('the next launch starts with the big strip again, not the quest entry, and a press turns it into the quest entry for that launch only', () => {
        const storage = fakeStorage();
        const first = stripUp({ storage });
        first.c.requestAllow(); // pressed in the first launch
        expect(first.c.quest().show).toBe(true);
        first.c.dispose();
        state = new GameState();
        const next = make({ storage }); // a new launch: no play time, no level-up
        expect(next.c.view()).toMatchObject({ show: true, allow: true, openBot: true }); // the strip, at once
        expect(next.c.quest().show).toBe(false);
        next.c.openBot();
        expect(next.c.view().show).toBe(false);
        expect(next.c.quest().show).toBe(true); // turned into the quest entry
        next.c.dispose();
        state = new GameState();
        const third = make({ storage });
        expect(third.c.view().show).toBe(true); // and again the strip in the launch after that
        expect(third.c.quest().show).toBe(false);
    });

    it('the popup answer of the launch before is not remembered either: a new launch can ask again', () => {
        const storage = fakeStorage({ [SEEN_KEY + '.301']: '1' });
        const made = make({ storage });
        made.c.requestAllow();
        made.access.calls.popups[0](false);
        expect(made.c.quest().show).toBe(true);
        made.c.dispose();
        state = new GameState();
        bot = new BotReachabilityModel();
        bot.applyAuth({ success: true, botReachable: false, botStartUrl: START });
        const next = make({ storage });
        next.c.requestAllow();
        expect(next.access.calls.popups).toHaveLength(1);
    });

    it('a storage that throws keeps the press for this page life only and breaks nothing', () => {
        const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
        const { c } = stripUp({ storage: broken });
        c.requestAllow();
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(true);
    });
});

describe('later launches: the strip is up at once once it was shown on this device', () => {
    /** A getItem / setItem store over a plain object, with a log of what was written. */
    function fakeStorage(initial = {}) {
        const data = { ...initial };
        const writes = [];
        return { data, writes, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { writes.push([k, v]); data[k] = v; } };
    }
    const KEY = SEEN_KEY + '.301'; // makeAccess() is Telegram user 301

    it('the first launch waits as before and remembers the moment the strip appeared', () => {
        const storage = fakeStorage();
        const { c } = make({ storage });
        expect(c.view().show).toBe(false);
        expect(storage.writes).toEqual([]);
        play(c, 5 * MIN);
        expect(c.view().show).toBe(true);
        expect(storage.writes).toEqual([[KEY, '1']]);
        play(c, MIN); // no second write while it stays up
        expect(storage.writes.length).toBe(1);
    });

    it('the next launch over the same storage shows the strip at the very start, with no play time and no level-up', () => {
        const storage = fakeStorage();
        play(make({ storage }).c, 5 * MIN);
        state = new GameState();
        const { c, changes } = make({ storage });
        expect(c.view()).toMatchObject({ show: true, allow: true, openBot: true });
        expect(changes()).toBe(0); // it was already up when the controller was built
        expect(storage.writes.length).toBe(1); // known already: nothing written again
    });

    it('a stored flag of another Telegram user does not count', () => {
        const storage = fakeStorage({ [SEEN_KEY + '.999']: '1' });
        expect(make({ storage }).c.view().show).toBe(false);
    });

    it('a launch that never showed the strip leaves nothing behind (a short visit does not count)', () => {
        const storage = fakeStorage();
        const { c } = make({ storage });
        play(c, 4 * MIN);
        expect(storage.writes).toEqual([]);
        c.dispose();
        expect(make({ storage }).c.view().show).toBe(false);
    });

    it('once the bot can write to the player, the stored flag shows nothing', () => {
        const storage = fakeStorage({ [KEY]: '1' });
        bot.applyAuth({ success: true, botReachable: true });
        expect(make({ storage }).c.view().show).toBe(false);
    });

    it('a storage that throws (a blocked WebView) or no storage at all keeps the first-launch wait and breaks nothing', () => {
        const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
        const { c } = make({ storage: broken });
        expect(c.view().show).toBe(false);
        play(c, 5 * MIN);
        expect(c.view().show).toBe(true);
        const { c: c2 } = make({ storage: null });
        play(c2, 5 * MIN);
        expect(c2.view().show).toBe(true);
    });

    it('an unknown user id still gets a key (anon), so the flag works outside a launch that names the user', () => {
        const storage = fakeStorage();
        const access = makeAccess({ userId: () => '' });
        play(make({ storage, access }).c, 5 * MIN);
        expect(storage.writes).toEqual([[SEEN_KEY + '.anon', '1']]);
    });
});

describe('a player who blocked the bot: the strip is due at once and the chat is the way back', () => {
    const blockedAuth = (over = {}) => ({ success: true, botReachable: false, botBlocked: true, botStartUrl: START, ...over });

    it('the handshake says blocked: the strip is up at the start of the launch, no level-up, no minutes, no stored flag, and it has only "open bot"', () => {
        bot.applyAuth(blockedAuth());
        const { c } = make({ storage: null });
        expect(c.view()).toMatchObject({ show: true, allow: false, openBot: true });
    });

    it('without the block the same player still waits for the first-launch rule', () => {
        bot.applyAuth({ success: true, botReachable: false, botStartUrl: START });
        const { c } = make({ storage: null });
        expect(c.view().show).toBe(false);
    });

    it('the strip that came for a block is remembered like any other (the flag is written once)', () => {
        bot.applyAuth(blockedAuth());
        const writes = [];
        const storage = { getItem: () => null, setItem: (k, v) => { writes.push([k, v]); } };
        make({ storage });
        expect(writes).toEqual([[SEEN_KEY + '.301', '1']]);
    });

    it('a signed launch that carries allows_write_to_pm does not bring the "allow" button back: a block is lifted in the chat only', () => {
        bot.applyAuth(blockedAuth());
        const { c } = make({ access: makeAccess({ allowsWriteToPm: () => true }) });
        expect(c.view()).toMatchObject({ show: true, allow: false, openBot: true });
    });

    it('a client that could show the popup and has not been asked still gets no "allow" button for a block', () => {
        bot.applyAuth(blockedAuth());
        const { c } = make({ access: makeAccess({ allowsWriteToPm: () => false, canRequestWriteAccess: () => true }) });
        expect(c.view()).toMatchObject({ show: true, allow: false });
    });

    it('a press of "open bot" opens the chat and turns the strip into the quest entry; a tap on that entry opens the chat again, never the popup', () => {
        bot.applyAuth(blockedAuth());
        const { c, access } = make();
        c.openBot();
        expect(access.calls.opened).toEqual([START]);
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(true);
        c.activateQuest();
        expect(access.calls.opened).toEqual([START, START]);
        expect(access.calls.popups).toHaveLength(0);
    });

    it('blocked without a Start link offers nothing to tap: no strip, no quest entry', () => {
        bot.applyAuth(blockedAuth({ botStartUrl: '' }));
        const { c } = make();
        expect(c.view().show).toBe(false);
        expect(c.quest().show).toBe(false);
    });

    it('a block reported by a poll brings the strip back after the player was reachable in this page life', () => {
        bot.applyAuth({ success: true, botReachable: true, botStartUrl: START });
        const { c, changes } = make();
        play(c, 10 * MIN);
        expect(c.view().show).toBe(false);
        bot.applyReachability({ reachable: false }); // a bare false still changes nothing
        expect(c.view().show).toBe(false);
        bot.applyReachability({ reachable: false, blocked: true });
        expect(c.view()).toMatchObject({ show: true, allow: false, openBot: true });
        expect(changes()).toBe(1);
    });

    it('a pressed strip whose player then blocks the bot shows the quest entry again, and the chat link is its action', () => {
        const { c, access } = make();
        play(c, 5 * MIN);
        c.openBot();
        bot.applyReachability({ reachable: true });
        expect(c.quest().show).toBe(false);
        bot.applyReachability({ reachable: false, blocked: true });
        expect(c.quest().show).toBe(true);
        c.activateQuest();
        expect(access.calls.opened.slice(-1)).toEqual([START]);
        expect(access.calls.popups).toHaveLength(0);
    });

    it('pressing Restart in the chat (the server says reachable, not blocked) takes the strip away for good', () => {
        bot.applyAuth(blockedAuth());
        const { c } = make();
        expect(c.view().show).toBe(true);
        bot.applyReachability({ reachable: true, blocked: false });
        expect(c.view().show).toBe(false);
        bot.applyReachability({ reachable: false });
        expect(c.view().show).toBe(false);
    });

    it('Telegram\'s activated event polls even while nothing is shown, so a block made in the background is noticed on return', () => {
        bot.applyAuth({ success: true, botReachable: true, botStartUrl: START });
        const { c, access } = make();
        expect(c.view().show).toBe(false);
        access.calls.activated[0]();
        expect(sent).toEqual([['RequestBotReachability']]);
    });

    it('activated does not poll for a player the banner is never for (unknown reachability: no Telegram identity, banner off)', () => {
        bot.reset();
        const { access } = make();
        access.calls.activated[0]();
        expect(sent).toEqual([]);
    });
});
