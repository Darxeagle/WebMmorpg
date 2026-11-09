// Regenerates clientJS/src/data/botBanner.json: the part of the bot-engagement data files the in-canvas "let the bot write to you" strip needs.
//
//   node clientJS/tools/syncBotBanner.mjs            write the copy
//   node clientJS/tools/syncBotBanner.mjs --check    exit 1 when the committed copy differs from the sources
//
// Sources (the game designer owns the content): shared/bot/engagement/messages.json (`banner.texts`, `buttons.allow`, `buttons.openBot`) and
// rules.json (`banner`). The banner texts are converted from Telegram HTML to plain text HERE, once (`toPlainText`): the copy holds what the canvas draws.
// Why a copy and not an import: the client image is built from the clientJS folder alone (release/Dockerfile.client COPYs only
// clientJS), so the build cannot reach shared/bot/engagement. tests/data/botBanner.test.js fails when the copy has drifted; run this script and commit the result.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE_DIR = resolve(clientRoot, '..', 'shared', 'bot', 'engagement');
export const TARGET = join(clientRoot, 'src', 'data', 'botBanner.json');

function fail(message) {
    throw new Error(`bot banner data: ${message}`);
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"' };

/**
 * A bot message as the canvas draws it: the bot sends Telegram HTML (<b>, <i>, entities), the strip draws plain text. The tags go first, then every
 * entity the bot's text check accepts (&amp; &lt; &gt; &quot; and decimal &#NNN;) is decoded in ONE pass, so "&amp;lt;" becomes "&lt;" and not "<".
 */
export function toPlainText(html) {
    return String(html ?? '')
        .replace(/<\/?[a-z][^>]*>/gi, '')
        .replace(/&(?:(amp|lt|gt|quot)|#(\d+));/g, (whole, name, code) => {
            if (name) return NAMED_ENTITIES[name];
            const n = Number(code);
            return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
        })
        .trim();
}

/** The copy's content from the parsed source files. Throws when the sources do not have the shape the canvas strip can render. */
export function buildBotBannerData(messages, rules) {
    const banner = messages && messages.banner;
    if (!banner || !Array.isArray(banner.texts) || banner.texts.length === 0 || banner.texts.some((t) => typeof t !== 'string' || toPlainText(t) === '')) {
        fail('messages.json banner.texts must be a non-empty list of non-empty strings');
    }
    // The strip is plain canvas text with no facts to fill in: a slot would show up as a literal {name}.
    if (Array.isArray(banner.slots) && banner.slots.length > 0) fail('messages.json banner.slots must be empty (the client fills no slots; ask the lead)');
    // The quest-tracker row that takes the strip's place after a button press: one short title, no slots either.
    const quest = messages && messages.bannerQuest;
    if (!quest || !Array.isArray(quest.texts) || quest.texts.length === 0 || quest.texts.some((t) => typeof t !== 'string' || toPlainText(t) === '')) {
        fail('messages.json bannerQuest.texts must be a non-empty list of non-empty strings');
    }
    if (Array.isArray(quest.slots) && quest.slots.length > 0) fail('messages.json bannerQuest.slots must be empty (the client fills no slots; ask the lead)');
    const buttons = messages.buttons || {};
    for (const key of ['allow', 'openBot']) {
        if (typeof buttons[key] !== 'string' || buttons[key].trim() === '') fail(`messages.json buttons.${key} must be a non-empty string`);
    }
    const timing = rules && rules.banner;
    if (!timing || !Number.isFinite(timing.afterMinutes) || timing.afterMinutes < 0 || typeof timing.afterFirstLevelUp !== 'boolean') {
        fail('rules.json banner must be { afterMinutes: number >= 0, afterFirstLevelUp: boolean }');
    }
    return {
        banner: banner.texts.map(toPlainText), // plain text: the client draws exactly what the copy holds
        bannerQuest: quest.texts.map(toPlainText),
        buttons: { allow: buttons.allow, openBot: buttons.openBot },
        rules: { afterMinutes: timing.afterMinutes, afterFirstLevelUp: timing.afterFirstLevelUp },
    };
}

export function readSources(dir = SOURCE_DIR) {
    const read = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
    return { messages: read('messages.json'), rules: read('rules.json') };
}

export function render(data) {
    return `${JSON.stringify(data, null, 4)}\n`;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const { messages, rules } = readSources();
    const text = render(buildBotBannerData(messages, rules));
    if (process.argv.includes('--check')) {
        let current = '';
        try { current = readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n'); } catch { /* missing = drift */ }
        if (current !== text) {
            console.error('src/data/botBanner.json differs from the bot-engagement data files: run node clientJS/tools/syncBotBanner.mjs');
            process.exit(1);
        }
        console.log('src/data/botBanner.json is up to date');
    } else {
        mkdirSync(dirname(TARGET), { recursive: true });
        writeFileSync(TARGET, text);
        console.log(`wrote ${TARGET}`);
    }
}
