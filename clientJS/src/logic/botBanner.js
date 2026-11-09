// The in-canvas "let the Telegram bot write to you" strip, decided as pure functions (no DOM, no models, no clock): when it shows and which buttons it has,
// and which of the designer's texts it says. The controller (app/controllers/botBannerController.js) feeds it; the strip itself is gui/hud/botBanner.js.
// Decisions: .claude/design/bot-engagement/DECISIONS.md D6.

/** While the strip is up the client asks the server "can the bot write to me now?" this often (ms of play), besides on Telegram's `activated` event. */
export const POLL_MS = 30000;

/**
 * Whether the strip shows, and which buttons it carries.
 *
 *   inTelegram            the page is a Telegram Mini App (outside it the bot has nothing to do with the player: never shown)
 *   reachable             what the server last said: true | false | null (null = never show). Pass true once it was ever true: it stays gone for the page life
 *   minutesPlayed         minutes of play in this page life
 *   leveledUp             the character gained a level in this page life
 *   seenBefore            the strip was already shown to this player on this device (an earlier launch): from then on it is up at once, without the
 *                         first-level-up / minutes wait of a first launch
 *   rules                 data/rules.json `banner`: { afterMinutes, afterFirstLevelUp }
 *   allowsWriteToPm       the SIGNED launch data said the player already allowed the bot (initDataUnsafe.user.allows_write_to_pm === true)
 *   allowAnswered         the write-access popup was answered in this page life (either way: asking again is pointless)
 *   canRequestWriteAccess the Telegram client is new enough for requestWriteAccess (Bot API 6.9)
 *   hasStartUrl           the server gave the bot's Start link
 *   blocked               the server says the player blocked the bot (AuthResult.botBlocked / BotReachability.blocked): due at once, and only the chat can help
 *                         (Telegram lifts a block there), so the "allow" button is not offered
 * Returns { show, allow, openBot }; the two buttons are false whenever `show` is. A strip with no button to offer is not shown.
 */
export function bannerView({
    inTelegram, reachable, minutesPlayed = 0, leveledUp = false, seenBefore = false, rules, allowsWriteToPm = false, allowAnswered = false,
    canRequestWriteAccess = true, hasStartUrl = false, blocked = false,
}) {
    const none = { show: false, allow: false, openBot: false };
    if (!inTelegram || reachable !== false) return none;
    const r = rules || {};
    const due = blocked || seenBefore || (r.afterFirstLevelUp === true && leveledUp) || minutesPlayed >= (Number(r.afterMinutes) || 0);
    if (!due) return none;
    const allow = !blocked && !allowsWriteToPm && !allowAnswered && canRequestWriteAccess;
    const openBot = Boolean(hasStartUrl);
    if (!allow && !openBot) return none;
    return { show: true, allow, openBot };
}

/**
 * The quest-tracker row that takes the strip's place after a strip button was pressed (DECISIONS D6, amended 2026-11-06): shown while the bot cannot write to the
 * player, and a tap on it ALWAYS asks Telegram's write-access popup (`popup`), whatever was answered before. Only a client that cannot show that popup (older than
 * Bot API 6.9) falls back to the bot's chat link (`link`); with neither there is nothing to tap, so the row is not shown. Pure.
 *
 *   inTelegram / reachable / canRequestWriteAccess / hasStartUrl   as for `bannerView`
 *   pressed   a button on the strip was pressed in this launch
 *   blocked   the player blocked the bot: the popup cannot lift a block (the chat can), so a tap opens the chat link; with no link there is nothing to tap
 * Returns { show, popup, link }.
 */
export function questEntryView({ inTelegram, reachable, pressed, canRequestWriteAccess = true, hasStartUrl = false, blocked = false }) {
    const popup = canRequestWriteAccess && !blocked;
    const link = !popup && Boolean(hasStartUrl);
    const show = Boolean(inTelegram && reachable === false && pressed && (popup || link));
    return { show, popup: show && popup, link: show && link };
}

/**
 * The variant a player always sees: `texts[userId % texts.length]`, like the bot's own rotation (an unknown id gets the first one). The texts are
 * already plain (tools/syncBotBanner.mjs turns the bot's Telegram HTML into plain text once, when it writes src/data/botBanner.json).
 */
export function pickText(texts, userId) {
    if (!Array.isArray(texts) || texts.length === 0) return '';
    const n = Number(userId);
    const i = Number.isFinite(n) ? Math.abs(Math.trunc(n)) % texts.length : 0;
    return String(texts[i] ?? '');
}
