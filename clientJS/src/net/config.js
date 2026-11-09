// Where the client finds the game server and the static files (maps, art-cache, sprites). Pure: it takes a
// location-like object, so it is testable without a browser.
//
// Resolution order, first hit wins (D18):
//   1. the page URL query:      ?server=http://host:5000&static=http://host:8090
//   2. window.__CONFIG__:       { server, static } (a hosting page may inject it; apiBase/staticBase also accepted)
//   3. defaults:
//        - served from a local dev host (localhost, 127.0.0.1, [::1], *.localhost): server http://<host>:5000, static = the
//          page's own origin (tools/dev.mjs serves /maps, /art-cache and /sprites next to the page). `localhost` stays as given.
//        - anywhere else: Godot's production URLs.
// Other flags read from the query: `tglogin=0` (no automatic Telegram login), `trace-net` (log every packet type), `enter=1` (the bot's
// "Enter the game" button: an account with exactly one character skips the lobby, see app/appFlow.js `directEntryId`).

export const PROD_SERVER = 'https://webrpg-server.darxeagle.com';
export const PROD_STATIC = 'https://webrpg.darxeagle.com';
export const LOCAL_SERVER_PORT = 5000;

/** Hosts that count as "local development" (the server's CORS allow-list already accepts the localhost origins). */
export function isLocalHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h.endsWith('.localhost');
}

/** An http(s) URL without trailing slashes, or '' for anything else (an override must not become a javascript: or data: URL). */
export function cleanUrl(value) {
    const s = String(value ?? '').trim();
    if (!/^https?:\/\/[^\s/]+/i.test(s)) return '';
    return s.replace(/\/+$/, '');
}

/** The WebSocket endpoint of a REST base: http -> ws, https -> wss, plus /ws. */
export function wsUrlFor(apiBase) {
    return apiBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://') + '/ws';
}

function isOff(value) {
    return ['0', 'false', 'off', 'no'].includes(String(value).trim().toLowerCase());
}

/**
 * @param {{location?: {search?: string, hostname?: string, origin?: string, protocol?: string}, injected?: object}} [opts]
 *   `location` = window.location, `injected` = window.__CONFIG__.
 * @returns {{apiBase: string, wsUrl: string, staticBase: string, telegramAutologin: boolean, traceNet: boolean, enterDirect: boolean, query: Object<string,string>}}
 */
export function resolveConfig({ location = {}, injected = null } = {}) {
    const params = new URLSearchParams(location.search || '');
    const query = {};
    for (const [k, v] of params) query[k] = v;

    const injectedServer = cleanUrl(injected && (injected.server ?? injected.apiBase));
    const injectedStatic = cleanUrl(injected && (injected.static ?? injected.staticBase));

    const local = isLocalHost(location.hostname);
    let apiBase = cleanUrl(query.server) || injectedServer;
    let staticBase = cleanUrl(query.static) || injectedStatic;
    if (!apiBase) apiBase = local ? `http://${location.hostname}:${LOCAL_SERVER_PORT}` : PROD_SERVER;
    if (!staticBase) staticBase = local ? cleanUrl(location.origin) || `http://${location.hostname}:8090` : PROD_STATIC;

    return {
        apiBase,
        wsUrl: wsUrlFor(apiBase),
        staticBase,
        telegramAutologin: !('tglogin' in query && isOff(query.tglogin)),
        traceNet: 'trace-net' in query && !isOff(query['trace-net']),
        enterDirect: query.enter === '1', // exactly what the bot's button sends
        query,
    };
}
