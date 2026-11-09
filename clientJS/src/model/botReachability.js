import { Emitter } from '../core/emitter.js';
import * as read from './read.js';

/** The only links the client will open for "open bot": the game's own bot link (the server builds `https://t.me/<bot>`, deliberately without a `start` parameter: in a chat that was already started Telegram answers such a link by sending `/start` itself). */
const BOT_LINK = /^https:\/\/t\.me\//i;

/**
 * Can the Telegram bot write to this player? Account level (it belongs to the logged-in Telegram account, not to a character), so the Session owns the
 * instance (`session.botReach`) and feeds it from the lobby packets: it must exist before the game chunk is even loaded.
 *
 *   reachable      true | false | null   null = never show the banner (no Telegram identity, banner switched off on the server, or the server
 *                                        is too old to say); false = the bot cannot write yet; true = it can
 *   blocked        boolean   the player blocked the bot (only ever true next to reachable === false): the prompt is due at once and the chat is the way back
 *   startUrl       '' | the bot's Start link (AuthResult.botStartUrl; '' = the server has no bot name, so there is no "open bot" button)
 *   allowAnswer    null | true | false   what the player answered the Telegram write-access popup in THIS page life (null = not asked yet)
 *   allowAnswered  allowAnswer !== null
 *
 * Fed by AuthResult (top-level fields `botReachable`, `botBlocked`, `botStartUrl`) and the `BotReachability` packet ({ reachable, blocked }); the server never
 * pushes it, the client asks (RequestBotReachability). A server that does not know `blocked` (older, or a stub) means false. Event: 'changed'.
 */
export class BotReachabilityModel extends Emitter {
    constructor() {
        super();
        this.reachable = null;
        this.blocked = false;
        this.startUrl = '';
        this.allowAnswer = null;
    }

    get allowAnswered() {
        return this.allowAnswer !== null;
    }

    /** An AuthResult packet (the envelope: fields at the top level, camelCase or PascalCase). A failed one says nothing. */
    applyAuth(msg) {
        if (!msg || msg.success !== true) return;
        const reachable = read.either(msg, 'botReachable', 'BotReachable', null);
        const url = String(read.either(msg, 'botStartUrl', 'BotStartUrl', ''));
        const known = typeof reachable === 'boolean' ? reachable : null;
        this._set(known, BOT_LINK.test(url) ? url : '', known === false && read.either(msg, 'botBlocked', 'BotBlocked', false) === true);
    }

    /** A BotReachability payload: { reachable, blocked }. A `reachable` that is not a boolean ignores the whole payload. */
    applyReachability(payload) {
        const reachable = payload ? payload.reachable : undefined;
        if (typeof reachable === 'boolean') this._set(reachable, this.startUrl, reachable === false && payload.blocked === true);
    }

    /** The player answered the write-access popup. */
    setAllowAnswer(allowed) {
        const next = Boolean(allowed);
        if (this.allowAnswer === next) return;
        this.allowAnswer = next;
        this.emit('changed');
    }

    /** Another account (logout): forget everything. */
    reset() {
        if (this.reachable === null && !this.blocked && this.startUrl === '' && this.allowAnswer === null) return;
        this.reachable = null;
        this.blocked = false;
        this.startUrl = '';
        this.allowAnswer = null;
        this.emit('changed');
    }

    _set(reachable, startUrl, blocked) {
        if (reachable === this.reachable && startUrl === this.startUrl && blocked === this.blocked) return;
        this.reachable = reachable;
        this.startUrl = startUrl;
        this.blocked = blocked;
        this.emit('changed');
    }
}
