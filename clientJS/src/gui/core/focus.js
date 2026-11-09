// Focus: who gets the keyboard. A gui TextField (src/gui/keyboard) takes the focus when tapped; while something has it, `isTyping()` is true and
// the world input must not treat letters as movement / hotbar keys.
//
//   const focus = createFocus({ doc });
//   focus.set(widget)       give the keyboard to `widget` (the previous holder gets onBlur()); widget.onFocus() is called
//   focus.clear()           take it away (widget.onBlur())
//   focus.current           the holder or null;   focus.isTyping()  current !== null
//   focus.on('change', fn)  fn(widget | null): the on-screen keyboard shows / hides itself from this
//
// A holder implements any of:  onFocus(), onBlur(), onKey(e) -> boolean (true = handled)  where e = { key, code, shift, ctrl, alt, repeat, preventDefault }.
// PHYSICAL keyboard: one capture-phase `keydown` listener on the document feeds the holder through onKey; when it handles the key the event is
// prevented and stopped, so WASD typed into a field never walks the character. Escape with a holder that does not handle it clears the focus.
// Without a holder nothing is intercepted. (No hidden DOM <input> exists while the world runs: that would break the canvas in Telegram's WebView.)
//
// Wiring for the world input (world/worldInput.js): pass `typing: focus.isTyping` and treat it like the DOM test, e.g. in the keydown handler
// `if (isTyping(doc) || focus.isTyping()) return;`.

export function createFocus({ doc = globalThis.document } = {}) {
    let current = null;
    const listeners = new Set();
    const ev = { key: '', code: '', shift: false, ctrl: false, alt: false, repeat: false, preventDefault: null };

    function emit() {
        for (const fn of [...listeners]) fn(current);
    }

    function set(widget) {
        if (widget === current) return;
        const prev = current;
        current = widget || null;
        if (prev && prev.onBlur) prev.onBlur();
        if (current && current.onFocus) current.onFocus();
        emit();
    }

    function clear() {
        set(null);
    }

    function onKeyDown(e) {
        if (!current) return;
        if (current.destroyed) { clear(); return; }
        ev.key = e.key;
        ev.code = e.code;
        ev.shift = Boolean(e.shiftKey);
        ev.ctrl = Boolean(e.ctrlKey || e.metaKey);
        ev.alt = Boolean(e.altKey);
        ev.repeat = Boolean(e.repeat);
        ev.preventDefault = () => e.preventDefault();
        const handled = current.onKey ? current.onKey(ev) === true : false;
        if (handled) {
            e.preventDefault();
            if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        } else if (e.key === 'Escape') {
            clear();
            e.preventDefault();
            e.stopPropagation(); // the Escape that ends typing must not also close a window
        }
    }

    if (doc && doc.addEventListener) doc.addEventListener('keydown', onKeyDown, true);

    return {
        set,
        clear,
        get current() { return current; },
        /** Arrow property: safe to pass around as `typing: focus.isTyping`. */
        isTyping: () => current !== null,
        has: (widget) => current === widget,
        on(event, fn) {
            if (event !== 'change') throw new Error(`unknown focus event ${event}`);
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        dispose() {
            if (doc && doc.removeEventListener) doc.removeEventListener('keydown', onKeyDown, true);
            current = null;
            listeners.clear();
        },
    };
}
