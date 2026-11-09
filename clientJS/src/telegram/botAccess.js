// What the "let the bot write to you" strip asks of Telegram's WebApp, behind one small object so the controller never touches `window`
// (and a test hands it a stub). Every call is version-guarded and try/caught (shell.js callIfSupported): an old client or a plain browser just does nothing.
//
//   const access = createBotAccess({ win });
//   access.inTelegram()              the page is a Telegram Mini App
//   access.userId()                  the Telegram user id as a decimal string ('' when unknown): the stable text rotation key
//   access.allowsWriteToPm()         the launch data said the player already allowed the bot (initDataUnsafe.user.allows_write_to_pm === true)
//   access.canRequestWriteAccess()   Bot API 6.9+ (WRITE_ACCESS_MIN_VERSION)
//   access.requestWriteAccess(cb)    Telegram's popup; cb(allowed: boolean) once the player answered
//   access.openBot(url)              WebApp.openTelegramLink(url): the bot chat opens over the app
//   access.onActivated(fn) -> off    Telegram's `activated` event (Bot API 8.0: the app is in front again, e.g. back from the bot chat); a client
//                                    that does not know the event is tolerated
// `initData` is never read here.

import { callIfSupported, supports } from './shell.js';
import * as telegramEnv from '../net/telegramEnv.js';

/** WebApp.requestWriteAccess arrived with Bot API 6.9. */
const WRITE_ACCESS_MIN_VERSION = '6.9';

export function createBotAccess({ win = globalThis.window } = {}) {
    const webApp = () => (win && win.Telegram && win.Telegram.WebApp) || null;
    const tg = () => telegramEnv.readTg(win);
    return {
        inTelegram: () => telegramEnv.inTelegram(tg()),
        userId: () => telegramEnv.userId(telegramEnv.user(tg())),
        allowsWriteToPm: () => telegramEnv.user(tg()).allows_write_to_pm === true,
        canRequestWriteAccess() {
            const app = webApp();
            return supports(app, WRITE_ACCESS_MIN_VERSION) && typeof app.requestWriteAccess === 'function';
        },
        requestWriteAccess(onAnswer) {
            callIfSupported(webApp(), WRITE_ACCESS_MIN_VERSION, (w) => w.requestWriteAccess((allowed) => onAnswer(allowed === true)));
        },
        openBot(url) {
            callIfSupported(webApp(), null, (w) => w.openTelegramLink(url));
        },
        onActivated(fn) {
            const app = webApp();
            if (!app || typeof app.onEvent !== 'function') return () => {};
            try { app.onEvent('activated', fn); } catch { return () => {}; }
            return () => {
                try { app.offEvent('activated', fn); } catch { /* an old client */ }
            };
        },
    };
}
