// "The page woke up": the tab became visible again or the browser went back online. A backgrounded WebView stops timers
// and may have lost the socket, so the net layer pings at once and a waiting reconnect retries at once (D16).

/**
 * @param {{window?: object, document?: object}} env window/document-like objects (injectable; default: the globals, if any)
 * @param {Function} fn called with no arguments on `visibilitychange` (only when the page is visible) and `online`
 * @returns {Function} unsubscribe
 */
export function onWake(env, fn) {
    const win = env && 'window' in env ? env.window : globalThis.window;
    const doc = env && 'document' in env ? env.document : globalThis.document;
    const onVisibility = () => {
        if (!doc || doc.visibilityState === undefined || doc.visibilityState === 'visible') fn();
    };
    const onOnline = () => fn();
    if (doc && doc.addEventListener) doc.addEventListener('visibilitychange', onVisibility);
    if (win && win.addEventListener) win.addEventListener('online', onOnline);
    return () => {
        if (doc && doc.removeEventListener) doc.removeEventListener('visibilitychange', onVisibility);
        if (win && win.removeEventListener) win.removeEventListener('online', onOnline);
    };
}
