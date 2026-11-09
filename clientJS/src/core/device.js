// Is this a MOBILE client (a phone or tablet) or a PC? ONE rule for the whole client: the control scheme default, the camera, and the HUD layout (the stick,
// the skills' side, the room left for Telegram's own buttons) all ask here.
//
//   isMobileDevice({ userAgent, tgPlatform, maxTouchPoints, phoneParam })   pure rule
//   detectMobile(win, query)                                                 reads the window; `?phone=1` / `?phone=0` (query) force the answer
//
// Telegram says what it runs on (`WebApp.platform`: android, android_x, ios = mobile; tdesktop, macos, weba, webk, webz, unigram = PC) and that wins over the
// user agent (Telegram Desktop's webview is not a phone whatever its user agent says). Without Telegram: an Android / iOS user agent, or an iPad that
// reports a desktop Safari (Macintosh + touch). Deliberately NOT "has a touch screen": a touch laptop stays a PC.

const MOBILE_PLATFORM = /^(android|ios)/i;

export function isMobileDevice({ userAgent = '', tgPlatform = '', maxTouchPoints = 0, phoneParam = null } = {}) {
    if (phoneParam === '1') return true;
    if (phoneParam === '0') return false;
    const tg = String(tgPlatform || '').toLowerCase();
    if (tg && tg !== 'unknown') return MOBILE_PLATFORM.test(tg);
    const ua = String(userAgent || '');
    const ipadOs = /Macintosh/i.test(ua) && maxTouchPoints > 1; // iPadOS reports a desktop Safari UA
    return /Android|iPhone|iPad|iPod/i.test(ua) || ipadOs;
}

/** The answer for this window; `query` is the parsed page query (the `phone` key forces it). Never throws. */
export function detectMobile(win = globalThis.window, query = null) {
    try {
        const nav = (win && win.navigator) || {};
        const tg = win && win.Telegram && win.Telegram.WebApp;
        return isMobileDevice({
            userAgent: nav.userAgent || '',
            tgPlatform: (tg && tg.platform) || '',
            maxTouchPoints: nav.maxTouchPoints || 0,
            phoneParam: query && query.phone !== undefined ? String(query.phone) : null,
        });
    } catch {
        return false;
    }
}
