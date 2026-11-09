import { describe, it, expect } from 'vitest';
import { bannerView, pickText, POLL_MS, questEntryView } from '../../src/logic/botBanner.js';

const RULES = { afterMinutes: 5, afterFirstLevelUp: true };
// The first case a player meets: in Telegram, the bot cannot write, 5 minutes in, never asked, the server gave the Start link.
const BASE = {
    inTelegram: true, reachable: false, minutesPlayed: 5, leveledUp: false, rules: RULES,
    allowsWriteToPm: false, allowAnswered: false, canRequestWriteAccess: true, hasStartUrl: true,
};
const view = (over = {}) => bannerView({ ...BASE, ...over });

describe('bannerView: when the strip shows', () => {
    it('shows with both buttons once the bot cannot write and 5 minutes of play passed', () => {
        expect(view()).toEqual({ show: true, allow: true, openBot: true });
    });

    it('waits for the time: 4.99 minutes is too early, 5 is on time', () => {
        expect(view({ minutesPlayed: 4.99 }).show).toBe(false);
        expect(view({ minutesPlayed: 5 }).show).toBe(true);
        expect(view({ minutesPlayed: 0 }).show).toBe(false);
    });

    it('the first level-up shows it before the time is up (afterFirstLevelUp)', () => {
        expect(view({ minutesPlayed: 1, leveledUp: true }).show).toBe(true);
        expect(view({ minutesPlayed: 1, leveledUp: false }).show).toBe(false);
    });

    it('a level-up counts for nothing when the rules switch it off', () => {
        const rules = { afterMinutes: 5, afterFirstLevelUp: false };
        expect(view({ rules, minutesPlayed: 1, leveledUp: true }).show).toBe(false);
        expect(view({ rules, minutesPlayed: 5, leveledUp: true }).show).toBe(true);
    });

    it('missing rules mean "no waiting" rather than "never"', () => {
        expect(view({ rules: undefined, minutesPlayed: 0 }).show).toBe(true);
    });

    it('seenBefore (an earlier launch showed the strip) shows it at once: no level-up, no minutes to wait', () => {
        expect(view({ minutesPlayed: 0, leveledUp: false, seenBefore: true })).toEqual({ show: true, allow: true, openBot: true });
        expect(view({ minutesPlayed: 0, leveledUp: false, seenBefore: false }).show).toBe(false);
    });

    it('seenBefore changes nothing else: a reachable or unknown player, a non-Telegram page and a strip with no button stay hidden', () => {
        for (const reachable of [null, undefined, true]) expect(view({ seenBefore: true, minutesPlayed: 0, reachable }).show).toBe(false);
        expect(view({ seenBefore: true, minutesPlayed: 0, inTelegram: false }).show).toBe(false);
        expect(view({ seenBefore: true, minutesPlayed: 0, hasStartUrl: false, allowAnswered: true }).show).toBe(false);
    });

    it('reachable unknown (null / undefined) never shows, true never shows, only false does', () => {
        for (const reachable of [null, undefined, true]) expect(view({ reachable, minutesPlayed: 999, leveledUp: true })).toEqual({ show: false, allow: false, openBot: false });
        expect(view({ reachable: false }).show).toBe(true);
    });

    it('outside Telegram it is never shown, whatever the server says', () => {
        expect(view({ inTelegram: false, minutesPlayed: 999, leveledUp: true })).toEqual({ show: false, allow: false, openBot: false });
    });
});

describe('bannerView: which buttons', () => {
    it('allow goes when the signed launch data already says allowed (allows_write_to_pm)', () => {
        expect(view({ allowsWriteToPm: true })).toEqual({ show: true, allow: false, openBot: true });
    });

    it('allow goes once the popup was answered in this page life, yes or no', () => {
        expect(view({ allowAnswered: true })).toEqual({ show: true, allow: false, openBot: true });
    });

    it('allow goes on a Telegram client older than Bot API 6.9', () => {
        expect(view({ canRequestWriteAccess: false })).toEqual({ show: true, allow: false, openBot: true });
    });

    it('open bot exists only when the server gave the Start link', () => {
        expect(view({ hasStartUrl: false })).toEqual({ show: true, allow: true, openBot: false });
    });

    it('no button to offer means no strip', () => {
        expect(view({ hasStartUrl: false, allowAnswered: true })).toEqual({ show: false, allow: false, openBot: false });
        expect(view({ hasStartUrl: false, allowsWriteToPm: true })).toEqual({ show: false, allow: false, openBot: false });
        expect(view({ hasStartUrl: false, canRequestWriteAccess: false })).toEqual({ show: false, allow: false, openBot: false });
    });

    it('every combination of the inputs agrees with the written rule', () => {
        const bools = [false, true];
        for (const inTelegram of bools) for (const reachable of [null, false, true]) for (const leveledUp of bools) for (const late of bools) for (const seenBefore of bools) {
            for (const allowsWriteToPm of bools) for (const allowAnswered of bools) for (const canRequestWriteAccess of bools) for (const hasStartUrl of bools) {
                const got = view({ inTelegram, reachable, leveledUp, seenBefore, minutesPlayed: late ? 6 : 1, allowsWriteToPm, allowAnswered, canRequestWriteAccess, hasStartUrl });
                const due = leveledUp || late || seenBefore;
                const allow = !allowsWriteToPm && !allowAnswered && canRequestWriteAccess;
                const show = inTelegram && reachable === false && due && (allow || hasStartUrl);
                expect(got).toEqual({ show, allow: show && allow, openBot: show && hasStartUrl });
            }
        }
    });
});

describe('bannerView: a blocked bot', () => {
    it('is due at once (no level-up, no minutes, no stored flag) and offers only the chat link', () => {
        expect(view({ blocked: true, minutesPlayed: 0, leveledUp: false, seenBefore: false })).toEqual({ show: true, allow: false, openBot: true });
    });

    it('needs the false reachability and Telegram like any strip, and a link to open', () => {
        for (const reachable of [null, undefined, true]) expect(view({ blocked: true, reachable }).show).toBe(false);
        expect(view({ blocked: true, inTelegram: false }).show).toBe(false);
        expect(view({ blocked: true, hasStartUrl: false })).toEqual({ show: false, allow: false, openBot: false });
    });

    it('never offers "allow", whatever the popup state: a block is lifted in the chat only', () => {
        for (const allowsWriteToPm of [false, true]) for (const allowAnswered of [false, true]) for (const canRequestWriteAccess of [false, true])
            expect(view({ blocked: true, allowsWriteToPm, allowAnswered, canRequestWriteAccess }).allow).toBe(false);
    });
});

describe('questEntryView: the quest-tracker row after a button press', () => {
    const q = (over = {}) => questEntryView({ inTelegram: true, reachable: false, pressed: true, canRequestWriteAccess: true, hasStartUrl: true, ...over });

    it('shows once a button was pressed and the bot cannot write; a tap asks the popup', () => {
        expect(q()).toEqual({ show: true, popup: true, link: false });
    });

    it('not before a press, not when the bot can write or the answer is unknown, not outside Telegram', () => {
        expect(q({ pressed: false }).show).toBe(false);
        for (const reachable of [true, null, undefined]) expect(q({ reachable }).show).toBe(false);
        expect(q({ inTelegram: false }).show).toBe(false);
    });

    it('the popup is always the action when the client can show it, with or without a chat link', () => {
        expect(q({ hasStartUrl: false })).toEqual({ show: true, popup: true, link: false });
    });

    it('a blocked player gets the chat link instead of the popup, even on a client that can show it; without a link there is nothing to tap', () => {
        expect(q({ blocked: true })).toEqual({ show: true, popup: false, link: true });
        expect(q({ blocked: true, hasStartUrl: false })).toEqual({ show: false, popup: false, link: false });
        expect(q({ blocked: true, pressed: false }).show).toBe(false);
    });

    it('a client too old for the popup falls back to the chat link; with neither there is nothing to tap', () => {
        expect(q({ canRequestWriteAccess: false })).toEqual({ show: true, popup: false, link: true });
        expect(q({ canRequestWriteAccess: false, hasStartUrl: false })).toEqual({ show: false, popup: false, link: false });
    });
});

describe('pickText', () => {
    it('pickText is a stable choice by user id, like the bot (texts[id % length])', () => {
        const texts = ['zero', 'one', 'two'];
        expect(pickText(texts, '300')).toBe('zero');
        expect(pickText(texts, '301')).toBe('one');
        expect(pickText(texts, 302)).toBe('two');
        expect(pickText(texts, '301')).toBe(pickText(texts, '301'));
    });

    it('pickText takes the first variant for an unknown id, nothing for no texts, and hands the text over as it is (no second HTML rule)', () => {
        expect(pickText(['a', 'b'], '')).toBe('a');
        expect(pickText(['a', 'b'], 'nope')).toBe('a');
        expect(pickText(['x &amp; y'], '1')).toBe('x &amp; y');
        expect(pickText([], '5')).toBe('');
        expect(pickText(undefined, '5')).toBe('');
    });

    it('a 64-bit looking id stays safe (Telegram ids are below 2^53)', () => {
        expect(pickText(['a', 'b'], '5000000001')).toBe('b');
    });
});

describe('constants', () => {
    it('the poll is every 30 s', () => {
        expect(POLL_MS).toBe(30000);
    });
});
