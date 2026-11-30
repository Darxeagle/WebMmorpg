// First chunk entry: paints before anything heavy loads. The Telegram shell starts at once (its script load takes a moment),
// the perf hook is optional, then the app (lobby screens) is imported. The game chunk (handlers, controllers) and the world chunk (Pixi + the in-canvas interface) come later.
import { onError, onOpenRequest, getErrorCount, stamp } from './perf/errorLog.js'; // first: installs the global error collector before anything else runs
import './ui/theme.css';
import { startTelegramShell } from './telegram/shell.js';
import { initLocale, t } from './i18n/index.js';
import localeLoaders from './i18n/loaders.js';

let shell = null;
const app = document.getElementById('app');
// iOS pinch-zoom of the page (the viewport meta is ignored there): the game has its own pinch zoom.
document.addEventListener('gesturestart', (e) => e.preventDefault());

import('./perf/perf.js').then((m) => { if (m.initPerf) m.initPerf(); }).catch(() => {});

// The debug panel (a lazy chunk): a red badge once anything failed, 5 taps on the player's name, or ?debug=1. See perf/debugPanel.js.
stamp('boot');
let panelLoad = null;
const withPanel = (fn) => {
    if (!panelLoad) panelLoad = import('./perf/debugPanel.js').then((m) => m.ensurePanel());
    panelLoad.then(fn).catch((e) => { console.warn('debug panel unavailable', e); });
};
onError(() => withPanel((p) => p.showBadge()));
onOpenRequest(() => withPanel((p) => p.open()));
if (getErrorCount() > 0) withPanel((p) => p.showBadge());
if (/(^|[?&])debug=1(&|$)/.test(location.search)) withPanel((p) => p.open());

// Dev switch for on-device debugging (optional file `exp.json` next to index.html, fetched with no-store; absent in production = nothing happens).
// Keys, all optional: `css` (extra CSS text, appended to <head>), `classes` (class names added to <html>), `goto` (URL to redirect to),
// `clear` / `scale` / `power` / `webgl` / `preserve` (renderer: render/pixiRenderer.js), `tgskip` (['swipes', 'colors', 'fullscreen']: Telegram shell
// calls to skip, telegram/shell.js), `hide` (world layers to hide: ['ground', 'vignette', 'actors', 'plates']). Read once, exposed as window.__exp.
// Added for the Telegram empty-world diagnosis (D21/D22); the cause is fixed (the whole interface is drawn in the canvas), the switch stays for the next one.
const expLoad = fetch('./exp.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((e) => {
    window.__exp = e && typeof e === 'object' ? e : {};
    if (window.__exp.goto) location.replace(String(window.__exp.goto));
    if (window.__exp.css) {
        const st = document.createElement('style');
        st.textContent = String(window.__exp.css);
        document.head.appendChild(st);
    }
    for (const c of window.__exp.classes || []) document.documentElement.classList.add(String(c));
});

// The language is chosen and its table loaded BEFORE any screen is built (every text is built once, see i18n/index.js); a dev build marks a missing id with "!!".
expLoad.then(() => { shell = startTelegramShell(); }).then(() => initLocale({ win: window, loaders: localeLoaders, shell, markMissing: process.env.NODE_ENV !== 'production' })).then(() => Promise.all([import('./app/app.js'), import('./net/session.js'), import('./ui/viewport.js')])).then(([appModule, sessionModule, viewportModule]) => {
    const viewport = viewportModule.createViewport();
    const session = new sessionModule.Session();
    const instance = new appModule.App({ root: app, session, shell, viewport });
    window.__app = instance; // dev/debug handle
    // Agent / test hook (`?test=1`): window.__game, see perf/agentHook.js and tools/agent/. A separate chunk, never fetched otherwise.
    if (/(^|[?&])test=1(&|$)/.test(location.search)) import('./perf/agentHook.js').then((m) => m.installAgentHook(window));
    return instance.start();
}).catch((e) => {
    console.error('boot failed', e);
    app.textContent = t('error.boot_failed', { message: e && e.message ? e.message : String(e) });
});
