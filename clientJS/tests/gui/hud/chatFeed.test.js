import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ChatFeed, bubbleAlpha, MAX_ROWS, LIFE_MS, FADE_IN_MS, FADE_OUT_MS } from '../../../src/gui/hud/chatFeed.js';
import { makeGuiEnv } from '../keyboard/env.js';

let env;
let feed;
beforeEach(() => {
    env = makeGuiEnv({ w: 390, h: 800 });
    feed = new ChatFeed({ w: 200, h: 150 });
    env.gui.layers.hud.add(feed);
    env.gui.layout();
});
afterEach(() => env.dispose());

const msg = (n, text = `line ${n}`) => ({ senderName: `P${n}`, text });
const tick = (ms) => { feed.onUpdate(ms); env.gui.layout(); };

describe('bubbleAlpha', () => {
    it('fades in quickly, holds, then fades out to nothing at the end of its life', () => {
        expect(bubbleAlpha(0)).toBe(0);
        expect(bubbleAlpha(FADE_IN_MS / 2)).toBeCloseTo(0.5, 5);
        expect(bubbleAlpha(FADE_IN_MS)).toBe(1);
        expect(bubbleAlpha(LIFE_MS - FADE_OUT_MS)).toBe(1);
        expect(bubbleAlpha(LIFE_MS - FADE_OUT_MS / 2)).toBeCloseTo(0.5, 5);
        expect(bubbleAlpha(LIFE_MS)).toBe(0);
    });
});

describe('ChatFeed', () => {
    it('stacks the newest bubble on the bottom edge and moves the older ones up', () => {
        feed.addMessage(msg(1));
        feed.addMessage(msg(2));
        const [a, b] = feed.rows;
        expect(b.y + b.h).toBeCloseTo(feed.h, 5);
        expect(a.y + a.h).toBeLessThan(b.y);
        feed.addMessage(msg(3));
        expect(feed.rows[2].y + feed.rows[2].h).toBeCloseTo(feed.h, 5);
        expect(a.y + a.h).toBeLessThan(feed.rows[1].y);
    });

    it('keeps at most MAX_ROWS bubbles', () => {
        for (let i = 0; i < MAX_ROWS + 4; i++) feed.addMessage(msg(i));
        expect(feed.rows).toHaveLength(MAX_ROWS);
        expect(feed.rows[0].line.text).toBe(`line ${4}`);
    });

    it('drops the oldest when the stack would leave the top of the box', () => {
        feed.setBox(200, 40);
        for (let i = 0; i < 3; i++) feed.addMessage(msg(i));
        expect(feed.rows.length).toBeLessThan(3);
        expect(feed.rows[0].y).toBeGreaterThanOrEqual(0);
    });

    it('each bubble fades in, then out by itself and is removed after its life', () => {
        feed.addMessage(msg(1));
        const row = feed.rows[0];
        expect(row.alpha).toBe(0);
        tick(FADE_IN_MS);
        expect(row.alpha).toBe(1);
        tick(LIFE_MS - FADE_OUT_MS - FADE_IN_MS + FADE_OUT_MS / 2);
        expect(row.alpha).toBeCloseTo(0.5, 1);
        tick(FADE_OUT_MS);
        expect(feed.rows).toHaveLength(0);
        expect(feed.onUpdate(16)).toBe(false); // idle: it leaves the gui's update list
    });

    it('a bubble is as wide as its text, no wider than the feed, and the text is wrapped to the feed width', () => {
        feed.addMessage(msg(1, 'hi'));
        feed.addMessage(msg(2, 'a very long message that has to wrap at the width of the feed because it does not fit one line'));
        const [short, long] = feed.rows;
        expect(short.w).toBeLessThan(long.w);
        expect(long.w).toBeLessThanOrEqual(feed.w);
    });

    it('never takes a pointer (a tap goes through to the world)', () => {
        feed.addMessage(msg(1));
        expect(feed.interactive).toBeFalsy();
        for (const r of feed.rows) expect(r.interactive).toBeFalsy();
    });

    it('clear removes every bubble', () => {
        feed.addMessage(msg(1));
        feed.clear();
        expect(feed.rows).toHaveLength(0);
    });
});
