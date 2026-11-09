// Telegram Mini App shell (D20): the script block of clientGodot/web/telegram_shell.html ported to a module.
//
// Outside Telegram this decides "not Telegram" and does nothing else (no third-party script, no page change). Inside it:
//   * loads https://telegram.org/js/telegram-web-app.js (a failure or a 4 s timeout is tolerated),
//   * expand(), disableVerticalSwipes() (7.7), setHeaderColor/setBackgroundColor (6.1), setBottomBarColor (7.10), and on
//     Android / iOS requestFullscreen() (8.0; ?tgfullscreen=0|1 overrides), each only when the client's Bot API version has it,
//     each in try/catch,
//   * publishes window.__tg = {inTelegram, platform, version, initData, initDataUnsafe, user, startParam} and
//     window.__tgSafeArea = {top, right, bottom, left} (CSS px) exactly as src/net/telegramEnv.js reads them,
//   * publishes window.__tgHeader = {top, height, left, right} (CSS px): the device status bar and the row Telegram's own Close / menu buttons take
//     inside the safe area (src/net/telegramEnv.js headerBand), so the HUD can put its status strip between those buttons,
//   * keeps the safe area current on viewportChanged / safeAreaChanged / contentSafeAreaChanged / fullscreenChanged and on
//     resize / orientationchange, re-dispatching 'resize' so ui/viewport.js recomputes,
//   * `appReady()` calls Telegram's ready(): call it once the first screen is on the page.
// `initData` is never stored or logged here.

import { MAX_INSET_CSS } from '../net/telegramEnv.js';

export const TELEGRAM_SCRIPT = 'https://telegram.org/js/telegram-web-app.js';
export const PAPER = '#d9b774';
export const LOAD_TIMEOUT_MS = 4000;
/** The header `?tgheader=1` simulates (CSS px), measured on an Android phone in Telegram fullscreen. */
export const SIMULATED_HEADER = Object.freeze({ top: 28, height: 34, left: 90, right: 90 });

/**
 * The room (CSS px) Telegram's Close (left) and menu (right) buttons take, which the page cannot measure. Close is labelled in the user's language
 * ("Close" ~ 96, "Закрыть" ~ 118 on a 402 px wide phone, measured from a friend's iPhone screenshot); the menu pill is the same everywhere.
 */
export function headerSides(languageCode) {
    const english = /^en(-|$)/i.test(String(languageCode || 'en'));
    return { left: english ? 96 : 118, right: 96 };
}

/**
 * Whether the page was launched by Telegram, and the platform the URL hash names.
 * Inputs: { hash, userAgent, hasWebviewProxy, hasStoredParams }. Pure.
 */
export function detectLaunch({ hash = '', userAgent = '', hasWebviewProxy = false, hasStoredParams = false } = {}) {
    const params = new URLSearchParams(String(hash).replace(/^#/, ''));
    const platform = params.get('tgWebAppPlatform') || '';
    const launched = params.has('tgWebAppData') || params.has('tgWebAppVersion') || params.has('tgWebAppPlatform')
        || hasStoredParams || hasWebviewProxy || /Telegram/i.test(userAgent);
    return { launched, platform };
}

/** Whether to request fullscreen: `?tgfullscreen=0|1` wins, otherwise phones (android / ios) only. */
export function wantsFullscreen(search, platform) {
    const q = new URLSearchParams(search || '');
    if (q.has('tgfullscreen')) return q.get('tgfullscreen') !== '0';
    return platform === 'android' || platform === 'ios';
}

/**
 * The safe area in CSS px: per side the larger of Telegram's (safeAreaInset + contentSafeAreaInset) and the CSS env()
 * insets, rounded and limited to 0..MAX_INSET_CSS (net/telegramEnv.js: the one limit, also applied when ui/viewport.js reads the result). Pure.
 */
export function mergeSafeArea(device, content, env) {
    const out = {};
    for (const side of ['top', 'right', 'bottom', 'left']) {
        const telegram = (Number(device && device[side]) || 0) + (Number(content && content[side]) || 0);
        const e = Number(env && env[side]) || 0;
        out[side] = Math.min(MAX_INSET_CSS, Math.max(0, Math.round(Math.max(telegram, e))));
    }
    return out;
}

/** Whether there is a WebApp whose Bot API version is at least `minVersion` (null = any); never throws. The one version guard of every Telegram call. */
export function supports(webApp, minVersion) {
    try {
        return Boolean(webApp && (!minVersion || (webApp.isVersionAtLeast && webApp.isVersionAtLeast(minVersion))));
    } catch {
        return false;
    }
}

/** Calls fn(WebApp) when the client's Bot API version is at least `minVersion` (null = always); never throws. */
export function callIfSupported(webApp, minVersion, fn) {
    if (!supports(webApp, minVersion)) return;
    try {
        fn(webApp);
    } catch (e) {
        console.warn('Telegram WebApp call failed:', e);
    }
}

/**
 * Starts the shell. Returns { state, ready: Promise<void>, appReady() }.
 * Everything touching the page is injectable: { win, doc, timers: {setTimeout} }.
 */
export function startTelegramShell({ win = globalThis.window, doc = globalThis.document, timers } = {}) {
    const setTimer = (timers && timers.setTimeout) || ((fn, ms) => win.setTimeout(fn, ms));
    const state = {
        inTelegram: false, platform: 'unknown', version: '', initData: '', initDataUnsafe: {}, user: null, startParam: '',
    };
    win.__tg = state;
    win.__tgSafeArea = { top: 0, right: 0, bottom: 0, left: 0 };
    win.__tgHeader = { top: 0, height: 0, left: 0, right: 0 };
    const handle = { state, ready: Promise.resolve(), appReady() {} };

    let storedParams = false;
    try { storedParams = Boolean(win.sessionStorage && win.sessionStorage.getItem('__telegram__initParams')); } catch { /* blocked storage */ }
    const launch = detectLaunch({
        hash: (win.location && win.location.hash) || '',
        userAgent: (win.navigator && win.navigator.userAgent) || '',
        hasWebviewProxy: Boolean(win.TelegramWebviewProxy),
        hasStoredParams: storedParams,
    });
    if (!launch.launched) {
        // `?tgheader=1` pretends a Telegram header (a phone-sized status bar + the Close / menu row) in a plain browser, to lay the HUD out under it.
        if (new URLSearchParams((win.location && win.location.search) || '').has('tgheader')) {
            win.__tgSafeArea = { top: SIMULATED_HEADER.top + SIMULATED_HEADER.height, right: 0, bottom: 0, left: 0 };
            win.__tgHeader = { ...SIMULATED_HEADER };
        }
        return handle;
    }

    doc.documentElement.classList.add('tg');
    state.inTelegram = true;
    state.platform = launch.platform || 'unknown';
    let WA = null;

    // Reads env(safe-area-inset-*) through a throw-away element that is removed again at once: no DOM element may stay in the page while the
    // world animates (D21), even a hidden zero-size one.
    function envInsets() {
        let probe = null;
        try {
            probe = doc.createElement('div');
            probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;'
                + 'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
            doc.body.appendChild(probe);
            const cs = win.getComputedStyle(probe);
            return {
                top: parseFloat(cs.paddingTop) || 0, right: parseFloat(cs.paddingRight) || 0,
                bottom: parseFloat(cs.paddingBottom) || 0, left: parseFloat(cs.paddingLeft) || 0,
            };
        } catch {
            return { top: 0, right: 0, bottom: 0, left: 0 };
        } finally {
            if (probe && probe.parentNode) probe.parentNode.removeChild(probe);
        }
    }

    function updateSafeArea() {
        win.__tgSafeArea = mergeSafeArea(WA && WA.safeAreaInset, WA && WA.contentSafeAreaInset, doc.body ? envInsets() : null);
        // The header row is Telegram's content inset on top, under the device's own status bar inset.
        const deviceTop = Number(WA && WA.safeAreaInset && WA.safeAreaInset.top) || 0;
        const contentTop = Number(WA && WA.contentSafeAreaInset && WA.contentSafeAreaInset.top) || 0;
        const user = (WA && WA.initDataUnsafe && WA.initDataUnsafe.user) || null;
        win.__tgHeader = { top: Math.round(deviceTop), height: Math.round(contentTop), ...headerSides(user && user.language_code) };
        return win.__tgSafeArea;
    }

    function notifyResize() {
        updateSafeArea();
        win.dispatchEvent(new win.Event('resize'));
    }

    function setUp() {
        WA = (win.Telegram && win.Telegram.WebApp) || null;
        if (WA) {
            state.platform = WA.platform || state.platform;
            state.version = WA.version || '';
            state.initData = WA.initData || '';
            state.initDataUnsafe = WA.initDataUnsafe || {};
            state.user = (WA.initDataUnsafe && WA.initDataUnsafe.user) || null;
            state.startParam = (WA.initDataUnsafe && WA.initDataUnsafe.start_param) || '';
            // The script is there but says it is not inside Telegram (a plain browser, a link preview...).
            state.inTelegram = Boolean(WA.platform) && WA.platform !== 'unknown';
        }
        if (!state.inTelegram) {
            doc.documentElement.classList.remove('tg');
            return;
        }
        callIfSupported(WA, null, (w) => w.expand());
        if (!((win.__exp && win.__exp.tgskip) || []).includes('swipes')) callIfSupported(WA, '7.7', (w) => w.disableVerticalSwipes()); // a swipe down must not close the app: it is a game gesture
        const skip = (win.__exp && win.__exp.tgskip) || [];
        // Telegram tints its own Close / menu buttons from the header colour, and some clients drop the colour when the page goes fullscreen or the
        // theme flips: set it now and again after those events.
        const applyColors = () => {
            if (skip.includes('colors')) return;
            callIfSupported(WA, '6.1', (w) => { w.setHeaderColor(PAPER); w.setBackgroundColor(PAPER); });
            callIfSupported(WA, '7.10', (w) => w.setBottomBarColor(PAPER));
        };
        applyColors();
        if (!((win.__exp && win.__exp.tgskip) || []).includes('fullscreen') && wantsFullscreen(win.location && win.location.search, state.platform)) callIfSupported(WA, '8.0', (w) => w.requestFullscreen());
        updateSafeArea();
        if (WA) {
            for (const name of ['viewportChanged', 'safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged']) {
                try { WA.onEvent(name, notifyResize); } catch { /* an old client does not know the event */ }
            }
            for (const name of ['fullscreenChanged', 'themeChanged']) {
                try { WA.onEvent(name, applyColors); } catch { /* an old client does not know the event */ }
            }
            handle.appReady = () => callIfSupported(WA, null, (w) => w.ready());
        }
        win.addEventListener('orientationchange', () => setTimer(notifyResize, 250));
        win.addEventListener('resize', updateSafeArea);
        notifyResize();
    }

    handle.ready = new Promise((resolve) => {
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            try { setUp(); } catch (e) { console.error('Telegram set-up failed:', e); }
            resolve();
        };
        if (win.Telegram && win.Telegram.WebApp) {
            finish();
            return;
        }
        const script = doc.createElement('script');
        script.src = TELEGRAM_SCRIPT;
        script.async = true;
        script.onload = finish;
        script.onerror = () => { console.warn('telegram-web-app.js did not load; continuing without it'); finish(); };
        doc.head.appendChild(script);
        setTimer(finish, LOAD_TIMEOUT_MS);
    });
    return handle;
}
