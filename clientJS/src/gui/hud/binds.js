// A tiny subscription bag for the HUD pieces: every model / emitter subscription goes through `binds.on(...)`, `dispose()` drops them all.
// (The DOM HUD's `scope()` in ui/dom.js does the same job; this one has no DOM dependency so the gui does not need that file.)

export function createBinds() {
    const offs = [];
    return {
        /** Subscribes `fn` to `emitter`'s `event` (an Emitter: `on` returns the unsubscribe function). Returns that function. */
        on(emitter, event, fn) {
            if (!emitter || typeof emitter.on !== 'function') return () => {};
            const off = emitter.on(event, fn);
            offs.push(off);
            return off;
        },
        /** Runs `fn` on dispose (an unsubscribe of something that is not an Emitter). */
        add(fn) {
            offs.push(fn);
        },
        dispose() {
            for (const off of offs.splice(0)) off();
        },
    };
}
