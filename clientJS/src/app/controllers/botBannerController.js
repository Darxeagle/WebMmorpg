import { Emitter } from '../../core/emitter.js';
import { bannerView, pickText, POLL_MS, questEntryView } from '../../logic/botBanner.js';

/** localStorage key prefix of "the strip was shown to this Telegram user on this device"; the user id is appended. */
export const SEEN_KEY = 'webrpg.botBannerSeen';
/**
 * A tap on the quest entry is ignored this long (ms of play) after Telegram's popup was answered. The native popup can leave a second touch event for the page
 * the moment it closes; without this the answer "do not allow" was followed at once by the Start link (the owner saw the bot open right after declining).
 */
export const QUIET_AFTER_ANSWER_MS = 1500;

/**
 * The brain of the "let the Telegram bot write to you" prompt (DECISIONS.md D6 of the bot engagement build). It has two looks and the controller decides which:
 *   the STRIP (gui/hud/botBanner.js): a thin bar across the top, shown from the start of every launch (after the first-launch wait) until the player presses a button on it.
 *   Pressing ANY of its buttons turns it into the quest entry for the rest of that launch; the next launch starts with the strip again.
 *   the QUEST ENTRY (the same file, mounted first in the HUD quest tracker): from the press on, until the bot can write to the player, the prompt hangs there like a
 *   quest ("Allow the bot to send messages"); a tap on it ALWAYS asks Telegram's write-access popup (only a client too old for the popup gets the bot's chat link).
 * No DOM, no timers of its own: the frame loop drives it with `update(dtMs)` like the other controllers, and Telegram is reached through `access`
 * (telegram/botAccess.js), so a test hands it stubs.
 *
 *   new BotBannerController({ state, bot, commands, access, data, storage })
 *     state     GameState: the play clock only runs while a character is in the world; 'level_up' of the self player is the "first level-up" signal
 *     bot       BotReachabilityModel (session.botReach): what the server last said
 *     commands  GameCommands: reportWriteAccess(allowed), requestBotReachability()
 *     access    createBotAccess(): inTelegram / userId / allowsWriteToPm / canRequestWriteAccess / requestWriteAccess / openBot / onActivated
 *     data      src/data/botBanner.json: { banner: [texts], bannerQuest: [texts], buttons: { allow, openBot }, rules: { afterMinutes, afterFirstLevelUp } }
 *     storage   { getItem, setItem } that never throws (appFlow.safeLocalStorage), or null. One flag per Telegram user on this device: "the strip was shown"
 *               (the next launch shows it at once, instead of waiting for the first level-up / minutes again). The press of a button is NOT remembered: every launch
 *               starts with the strip. Without storage the flag only lasts for the page life.
 *   controller.view()           the strip now: { show, allow, openBot, text, allowLabel, openBotLabel }
 *   controller.quest()          the quest entry now: { show, text }
 *   controller.update(dtMs)     per frame: play time, and the 30 s reachability poll while either look is up
 *   controller.requestAllow()   the strip's "allow" button: Telegram's popup, then ReportWriteAccess{allowed}
 *   controller.openBot()        the strip's "open bot" button: the bot's Start link inside Telegram
 *   controller.activateQuest()  a tap on the quest entry: Telegram's popup, always (the chat link only on a client that cannot show it)
 *   Event 'changed'             the strip or the quest entry appeared, went or changed its buttons (the views read `view()` / `quest()`)
 * Once the server has said reachable (ever, in this page life) neither look comes back, except when it later says the player BLOCKED the bot (`bot.blocked`, from
 * the handshake or a poll): then the strip is due at once, with only the "open bot" button (Telegram lifts a block in the chat; the popup cannot), and a tap on
 * the quest entry opens the chat.
 */
export class BotBannerController extends Emitter {
    constructor({ state, bot, commands, access, data, storage = null }) {
        super();
        this.state = state;
        this.bot = bot;
        this.commands = commands;
        this.access = access;
        this.data = data;
        this.storage = storage;
        this._seenKey = `${SEEN_KEY}.${access.userId() || 'anon'}`;
        this._seenBefore = this._readFlag(this._seenKey);
        this._pressed = false; // for this launch only
        this._playMs = 0;
        this._leveledUp = false;
        this._sincePollMs = 0;
        this._gone = false;
        this._asking = false;
        this._quietUntilMs = 0; // play time before which a tap on the quest entry is ignored (QUIET_AFTER_ANSWER_MS after an answer)
        this._key = '';
        this._shown = false;
        this._playerOff = null;
        this._offs = [bot.on('changed', () => this.refresh()), state.on('self_player_changed', (player) => this._watchPlayer(player))];
        if (state.selfPlayer) this._watchPlayer(state.selfPlayer);
        // Back from the bot's chat (or any other app): ask at once instead of waiting for the next poll. Also when nothing is shown but the player WAS reachable: they
        // may have blocked the bot while the Mini App was in the background, and the answer then brings the strip back (a block is the one thing that does).
        if (access.inTelegram()) this._offs.push(access.onActivated(() => { if (this._shown || this._gone) this.poll(); }));
        this.refresh();
    }

    /**
     * What the server last said, with "ever reachable in this page life" kept: true | false | null (null = never show). Only a reported BLOCK takes a gone
     * prompt back (the player really cut the bot off); a bare `false` after a `true` is still ignored.
     */
    _reachable() {
        if (this.bot.blocked) return false;
        return this._gone || this.bot.reachable === true ? true : this.bot.reachable;
    }

    /** The strip's decision: { show, allow, openBot } (logic/botBanner.js). A pressed button means it was due long ago. */
    _base() {
        return bannerView({
            inTelegram: this.access.inTelegram(),
            reachable: this._reachable(),
            minutesPlayed: this._playMs / 60000,
            leveledUp: this._leveledUp,
            seenBefore: this._seenBefore || this._pressed,
            rules: this.data.rules,
            allowsWriteToPm: this.access.allowsWriteToPm(),
            allowAnswered: this.bot.allowAnswered,
            canRequestWriteAccess: this.access.canRequestWriteAccess(),
            hasStartUrl: this.bot.startUrl !== '',
            blocked: this.bot.blocked,
        });
    }

    /** The strip: shown while nothing on it was pressed. */
    view() {
        const b = this._base();
        const show = b.show && !this._pressed;
        return {
            show,
            allow: show && b.allow,
            openBot: show && b.openBot,
            text: pickText(this.data.banner, this.access.userId()),
            allowLabel: this.data.buttons.allow,
            openBotLabel: this.data.buttons.openBot,
        };
    }

    /** The quest entry's decision (logic/botBanner.js questEntryView): { show, popup, link }. */
    _questView() {
        return questEntryView({
            inTelegram: this.access.inTelegram(),
            reachable: this._reachable(),
            pressed: this._pressed,
            canRequestWriteAccess: this.access.canRequestWriteAccess(),
            hasStartUrl: this.bot.startUrl !== '',
            blocked: this.bot.blocked,
        });
    }

    /** The quest entry: there once a strip button was pressed, until the bot can write to the player. */
    quest() {
        const text = pickText(this.data.bannerQuest, this.access.userId());
        return { show: this._questView().show && text !== '', text };
    }

    update(dtMs) {
        if (!this.state.isInGame()) return;
        this._playMs += Math.max(0, dtMs);
        const wasShown = this._shown;
        this.refresh();
        // The poll cadence starts when the prompt appears (in either look).
        if (wasShown && this._shown) {
            this._sincePollMs += Math.max(0, dtMs);
            if (this._sincePollMs >= POLL_MS) this.poll();
        } else {
            this._sincePollMs = 0;
        }
    }

    /** RequestBotReachability: the answer (BotReachability) lands in the model, which refreshes the views. */
    poll() {
        this._sincePollMs = 0;
        return this.commands.requestBotReachability();
    }

    requestAllow() {
        if (this._asking || !this._base().allow) return;
        this._press();
        this._ask();
    }

    /** Telegram's write-access popup, then ReportWriteAccess{allowed}. Whoever calls it has decided that asking is right (the strip's button or the quest entry). */
    _ask() {
        if (this._asking) return;
        this._asking = true;
        this.access.requestWriteAccess((allowed) => {
            this._asking = false;
            this._quietUntilMs = this._playMs + QUIET_AFTER_ANSWER_MS;
            this.bot.setAllowAnswer(allowed);
            this.commands.reportWriteAccess(allowed);
        });
    }

    openBot() {
        if (!this._base().openBot) return;
        this._press();
        this.access.openBot(this.bot.startUrl);
    }

    /**
     * A tap on the quest entry: Telegram's popup, ALWAYS (the owner's rule, 2026-11-06), whatever was answered before. Only a client that cannot show the popup
     * (older than Bot API 6.9) gets the bot's chat link instead.
     */
    activateQuest() {
        if (this._asking || this._playMs < this._quietUntilMs) return; // the popup is open, or it has just been answered (see QUIET_AFTER_ANSWER_MS)
        const q = this._questView();
        if (q.popup) this._ask();
        else if (q.link) this.access.openBot(this.bot.startUrl);
    }

    /** Recomputes the views; emits 'changed' when the strip or the quest entry appears, goes or changes its buttons. */
    refresh() {
        if (this.bot.blocked) this._gone = false;
        else if (this.bot.reachable === true) this._gone = true;
        const v = this.view();
        const q = this.quest();
        const key = `${v.show ? 1 : 0}${v.allow ? 1 : 0}${v.openBot ? 1 : 0}${q.show ? 1 : 0}`;
        if (key === this._key) return;
        this._key = key;
        this._shown = v.show || q.show;
        if (v.show) this._rememberSeen();
        this.emit('changed');
    }

    /** A strip button was pressed: the strip goes (until the next launch) and the quest entry takes over. */
    _press() {
        if (this._pressed) return;
        this._pressed = true;
        this.refresh();
    }

    _readFlag(key) {
        try { return Boolean(this.storage && this.storage.getItem(key) === '1'); } catch { return false; }
    }

    /** The strip was shown: every later launch on this device shows it at once. A blocked or missing storage just keeps the first-launch wait. */
    _rememberSeen() {
        if (this._seenBefore || !this.storage) return;
        try { this.storage.setItem(this._seenKey, '1'); } catch { /* the preference just is not saved */ }
        this._seenBefore = true;
    }

    dispose() {
        if (this._playerOff) this._playerOff();
        this._playerOff = null;
        for (const off of this._offs.splice(0)) off();
    }

    _watchPlayer(player) {
        if (this._playerOff) this._playerOff();
        this._playerOff = player.on('level_up', () => {
            this._leveledUp = true;
            this.refresh();
        });
    }
}
