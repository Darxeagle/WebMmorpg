// The string-source guard (DECISIONS.md D6): the client carries a generated copy of the designer's banner data, because the release image builds the client from
// the clientJS folder alone. This test fails when the copy no longer matches shared/bot/engagement/*.json.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { buildBotBannerData, readSources, render, toPlainText, SOURCE_DIR, TARGET } from '../../tools/syncBotBanner.mjs';
import botBannerData from '../../src/data/botBanner.json';

const REGENERATE = 'run: node clientJS/tools/syncBotBanner.mjs (and commit src/data/botBanner.json)';

describe('src/data/botBanner.json', () => {
    it('the sources exist (a guard that silently skips would hide drift)', () => {
        expect(existsSync(SOURCE_DIR), `${SOURCE_DIR} is missing`).toBe(true);
    });

    it(`equals what the designer's messages.json and rules.json produce (${REGENERATE})`, () => {
        const { messages, rules } = readSources();
        const expected = buildBotBannerData(messages, rules);
        expect(botBannerData, REGENERATE).toEqual(expected);
        expect(readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n'), REGENERATE).toBe(render(expected));
    });

    it('has the shape the controller reads', () => {
        expect(botBannerData.banner.length).toBeGreaterThan(0);
        for (const t of botBannerData.banner) expect(typeof t).toBe('string');
        expect(typeof botBannerData.buttons.allow).toBe('string');
        expect(typeof botBannerData.buttons.openBot).toBe('string');
        expect(botBannerData.rules.afterMinutes).toBeGreaterThanOrEqual(0);
        expect(typeof botBannerData.rules.afterFirstLevelUp).toBe('boolean');
    });
});

describe('toPlainText (the one HTML rule of the banner)', () => {
    it('drops the Telegram HTML tags and keeps the words', () => {
        expect(toPlainText('Hello <b>hero</b> and <i>friends</i>')).toBe('Hello hero and friends');
        expect(toPlainText('<a href="https://t.me/x?a=1&amp;b=2">the bot</a>, <code>/start</code>')).toBe('the bot, /start');
        expect(toPlainText('  padded  ')).toBe('padded');
    });

    it('decodes every entity the bot\'s text check accepts: the four named ones and decimal numbers', () => {
        expect(toPlainText('a &lt; b &amp;&amp; c &gt; d &quot;q&quot;')).toBe('a < b && c > d "q"');
        expect(toPlainText('it&#39;s &#1088;&#1091;&#1089; &#128578;')).toBe('it\'s рус \u{1F642}');
    });

    it('decodes once: an escaped entity stays text, an escaped tag is not stripped as a tag', () => {
        expect(toPlainText('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;');
        expect(toPlainText('write &lt;b&gt; for bold')).toBe('write <b> for bold');
    });

    it('leaves what it cannot decode alone, and takes nothing for nothing', () => {
        expect(toPlainText('&#0; &#99999999; &nbsp; &')).toBe('&#0; &#99999999; &nbsp; &');
        expect(toPlainText(null)).toBe('');
        expect(toPlainText(undefined)).toBe('');
    });
});

describe('buildBotBannerData', () => {
    const messages = () => ({
        banner: { slots: [], texts: ['a', 'b'] },
        bannerQuest: { slots: [], texts: ['Allow the bot to send messages'] },
        buttons: { create: 'c', allow: 'Allow', openBot: 'Open', mute: 'm' },
        nudge: { slots: ['hero'], texts: ['not for the client'] },
    });
    const rules = () => ({ banner: { afterMinutes: 5, afterFirstLevelUp: true }, nudge: { afterHours: 3 } });

    it('keeps only what the strip needs', () => {
        expect(buildBotBannerData(messages(), rules())).toEqual({
            banner: ['a', 'b'], bannerQuest: ['Allow the bot to send messages'], buttons: { allow: 'Allow', openBot: 'Open' },
            rules: { afterMinutes: 5, afterFirstLevelUp: true },
        });
    });

    it('writes the banner texts as plain text, once, here', () => {
        const m = messages();
        m.banner.texts = ['Allow the <b>bot</b> &amp; relax', '<i>only markup</i>'];
        m.bannerQuest.texts = ['Allow the <b>bot</b>'];
        const built = buildBotBannerData(m, rules());
        expect(built.banner).toEqual(['Allow the bot & relax', 'only markup']);
        expect(built.bannerQuest).toEqual(['Allow the bot']);
    });

    it('refuses sources the canvas strip cannot render', () => {
        const bad = (mutate, what) => {
            const m = messages();
            const r = rules();
            mutate(m, r);
            expect(() => buildBotBannerData(m, r), what).toThrow(/bot banner data/);
        };
        bad((m) => { m.banner.texts = []; }, 'no texts');
        bad((m) => { m.banner.texts = ['ok', '  ']; }, 'blank text');
        bad((m) => { m.banner.texts = ['ok', '<b></b>']; }, 'a text that is only markup');
        bad((m) => { m.banner.slots = ['hero']; }, 'a slot the client cannot fill');
        bad((m) => { delete m.bannerQuest; }, 'no quest-entry text');
        bad((m) => { m.bannerQuest.texts = []; }, 'no quest-entry texts');
        bad((m) => { m.bannerQuest.texts = ['  ']; }, 'a blank quest-entry text');
        bad((m) => { m.bannerQuest.slots = ['hero']; }, 'a slot in the quest-entry text');
        bad((m) => { m.buttons.allow = ''; }, 'no allow label');
        bad((m) => { delete m.buttons.openBot; }, 'no open-bot label');
        bad((m, r) => { r.banner.afterMinutes = 'five'; }, 'minutes not a number');
        bad((m, r) => { r.banner.afterFirstLevelUp = 'yes'; }, 'level-up flag not a boolean');
        bad((m, r) => { delete r.banner; }, 'no banner rules');
    });
});
