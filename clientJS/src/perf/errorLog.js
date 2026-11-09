// Always-on diagnostics core: a global error collector, first-seen time stamps, and a registry of "probes" (functions that describe a part
// of the running game) for the debug panel (perf/debugPanel.js, loaded lazily). No DOM, no dependencies, tiny: it is part of the FIRST chunk
// and is the first module boot.js imports, so it is installed before anything else evaluates.
//
//   record(level, text)       one message into the ring buffer (30 entries, identical messages are merged into one entry with a counter)
//   install(win)              window 'error' (also failed <script>/<img>/<link> loads), 'unhandledrejection', and wrapped console.error / warn
//   stamp(name)               time (ms since page start) of the first occurrence of a named moment ('renderer-ready', 'first-draw', ...)
//   registerProbe(name, fn)   fn() -> plain object; collectProbes() calls every one (a throwing probe is reported, never propagated)
//   registerAction / runAction  named test hooks (window.__debugForceError uses them)
//   onError(fn) / requestOpen() / onOpenRequest(fn)   how boot.js learns that the panel must appear
//   setPanelOpen(bool) / isPanelOpen() / onPanelState(fn)   the DOM debug panel tells whether it is open: the running world PAUSES while it is
//                           (a DOM element above an animated canvas makes the canvas vanish in Telegram's Android WebView, D21)
//   setGuiBadge(bool) / isGuiBadge() / onGuiBadgeChange(fn)   true while the world draws the red "!N" badge itself (a gui widget): the DOM badge
//                           of the panel then stays hidden
//
// Only level 'error' counts toward the badge; 'warn' entries are kept for the report.

export const MAX_ENTRIES = 30;
const MAX_TEXT = 700;

const entries = [];
const index = new Map();
const errorListeners = new Set();
const openListeners = new Set();
const probes = new Map();
const actions = new Map();
const stamps = {};
let errorCount = 0;
let installed = false;

function now() {
    try { return Math.round(performance.now()); } catch { return 0; }
}

/** A short single-line description of anything that can be thrown, logged or rejected. Never throws. */
export function describe(value) {
    try {
        if (value === undefined) return 'undefined';
        if (value === null) return 'null';
        if (typeof value === 'string') return value;
        if (value instanceof Error || (typeof value === 'object' && typeof value.message === 'string' && typeof value.name === 'string')) {
            const frame = firstFrame(value.stack);
            return `${value.name}: ${value.message}${frame ? ` (${frame})` : ''}`;
        }
        if (typeof value === 'object') {
            const s = JSON.stringify(value);
            return s === undefined ? String(value) : s;
        }
        return String(value);
    } catch {
        return '[unprintable]';
    }
}

/** The first "at ..." line of a stack, reduced to `file:line:col` (a minified build has nothing better). */
function firstFrame(stack) {
    if (typeof stack !== 'string') return '';
    for (const raw of stack.split('\n')) {
        const m = /([^\s()@/\\]+:\d+:\d+)\)?\s*$/.exec(raw.trim());
        if (m) return m[1];
    }
    return '';
}

function keyOf(level, text) {
    return `${level}|${text}`;
}

/** Adds one message (merged with an identical earlier one). Returns the entry. */
export function record(level, text) {
    const t = String(text).slice(0, MAX_TEXT);
    const key = keyOf(level, t);
    let e = index.get(key);
    const at = now();
    if (e) {
        e.count++;
        e.last = at;
    } else {
        e = { level, text: t, count: 1, first: at, last: at };
        entries.push(e);
        index.set(key, e);
        if (entries.length > MAX_ENTRIES) {
            const old = entries.shift();
            index.delete(keyOf(old.level, old.text));
        }
    }
    if (level === 'error') {
        errorCount++;
        for (const fn of [...errorListeners]) {
            try { fn(e); } catch { /* a listener must not break the collector */ }
        }
    }
    return e;
}

/** The ring buffer, oldest first (live objects: copy before keeping). */
export function getEntries() {
    return entries;
}

/** How many 'error' messages were recorded (duplicates included). */
export function getErrorCount() {
    return errorCount;
}

export function onError(fn) {
    errorListeners.add(fn);
    return () => errorListeners.delete(fn);
}

// ---- time stamps ---------------------------------------------------------------------------------------------------------------------

/** Keeps the time (ms since page start) of the FIRST occurrence of `name`. Cheap enough for any code path that runs once. */
export function stamp(name) {
    if (!(name in stamps)) stamps[name] = now();
}

export function getStamps() {
    return stamps;
}

// ---- probes / actions / open requests ------------------------------------------------------------------------------------------------

export function registerProbe(name, fn) {
    probes.set(name, fn);
    return () => { if (probes.get(name) === fn) probes.delete(name); };
}

/** { name: result } of every probe; a probe that throws yields { error: '...' } for that name. */
export function collectProbes() {
    const out = {};
    for (const [name, fn] of probes) {
        try { out[name] = fn(); } catch (e) { out[name] = { error: describe(e) }; }
    }
    return out;
}

export function registerAction(name, fn) {
    actions.set(name, fn);
    return () => { if (actions.get(name) === fn) actions.delete(name); };
}

export function runAction(name, ...args) {
    const fn = actions.get(name);
    if (!fn) throw new Error(`no debug action "${name}"`);
    return fn(...args);
}

export function actionNames() {
    return [...actions.keys()];
}

/** Asks for the debug panel (5 taps on the player's name, a boot flag). boot.js answers by loading it. */
export function requestOpen() {
    for (const fn of [...openListeners]) {
        try { fn(); } catch { /* ignore */ }
    }
}

export function onOpenRequest(fn) {
    openListeners.add(fn);
    return () => openListeners.delete(fn);
}

// ---- the DOM panel's open state and the badge owner ----------------------------------------------------------------------------------

/** A boolean with change listeners: [get, set, onChange]. A throwing listener never breaks the others. */
function flag() {
    let value = false;
    const listeners = new Set();
    return [
        () => value,
        (on) => {
            if (Boolean(on) === value) return;
            value = Boolean(on);
            for (const fn of [...listeners]) {
                try { fn(value); } catch { /* ignore */ }
            }
        },
        (fn) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
    ];
}

const panelFlag = flag();
const badgeFlag = flag();
export const isPanelOpen = panelFlag[0];
export const setPanelOpen = panelFlag[1];
export const onPanelState = panelFlag[2];
export const isGuiBadge = badgeFlag[0];
export const setGuiBadge = badgeFlag[1];
export const onGuiBadgeChange = badgeFlag[2];

// ---- console helper for testing the diagnostics -----------------------------------------------------------------------------------------

/**
 * `window.__debugForceError(kind)`: 'error' (an uncaught exception), 'reject' (an unhandled rejection), 'console' (console.error),
 * 'decode' / 'decode:off' (createImageBitmap throws / is restored: exercises the <img> decode fallback), and the hooks other modules
 * register as actions: 'render:<stage>' (a render pass throws every frame, 'render:' clears it), 'builder' / 'builder:off'.
 */
export function forceError(kind = 'error', win = globalThis.window) {
    const [head, arg = ''] = String(kind).split(':');
    switch (head) {
        case 'error': setTimeout(() => { throw new Error('forced test error'); }, 0); return 'throwing';
        case 'reject': Promise.reject(new Error('forced test rejection')); return 'rejecting';
        case 'console': console.error('forced console.error'); return 'logged';
        case 'decode':
            if (arg === 'off') {
                if (win.__realCreateImageBitmap) win.createImageBitmap = win.__realCreateImageBitmap;
                return 'createImageBitmap restored';
            }
            if (!win.__realCreateImageBitmap) win.__realCreateImageBitmap = win.createImageBitmap;
            win.createImageBitmap = () => Promise.reject(new Error('forced createImageBitmap failure'));
            return 'createImageBitmap now throws';
        case 'render': return runAction('break-render', arg);
        case 'builder': return runAction('break-builder', arg !== 'off');
        default: throw new Error(`unknown kind "${kind}" (error, reject, console, decode, decode:off, render:<stage>, builder, builder:off)`);
    }
}

// ---- installation ---------------------------------------------------------------------------------------------------------------------

function tagOf(target) {
    const tag = String(target.tagName || '').toLowerCase();
    const src = target.currentSrc || target.src || target.href || '';
    return `<${tag}> ${String(src).slice(0, 160)}`;
}

/** Hooks the page-global error sources once. `win` is injectable for tests. Returns false when already installed or without a window. */
export function install(win = globalThis.window) {
    if (installed || !win || typeof win.addEventListener !== 'function') return false;
    installed = true;
    win.__debugForceError = (kind) => forceError(kind, win);
    // Capture phase: a failed <script>/<img>/<link> load does not bubble.
    win.addEventListener('error', (ev) => {
        try {
            if (ev && ev.target && ev.target !== win && ev.target.tagName) {
                record('error', `resource failed: ${tagOf(ev.target)}`);
                return;
            }
            const where = ev && ev.filename ? ` @ ${String(ev.filename).split('/').pop()}:${ev.lineno}:${ev.colno}` : '';
            const what = ev && ev.error ? describe(ev.error) : String((ev && ev.message) || 'error');
            record('error', `${what}${where}`);
        } catch { /* never throw from the collector */ }
    }, true);
    win.addEventListener('unhandledrejection', (ev) => {
        try { record('error', `unhandled rejection: ${describe(ev && ev.reason)}`); } catch { /* ignore */ }
    });
    const con = win.console;
    if (con) {
        for (const level of ['error', 'warn']) {
            const original = con[level];
            if (typeof original !== 'function') continue;
            con[level] = function wrapped(...args) {
                try { record(level, args.map(describe).join(' ')); } catch { /* ignore */ }
                return original.apply(this, args);
            };
        }
    }
    return true;
}

/** Test hook: forgets everything (module state is global). */
export function resetForTests() {
    entries.length = 0;
    index.clear();
    errorListeners.clear();
    openListeners.clear();
    panelFlag[1](false);
    badgeFlag[1](false);
    probes.clear();
    actions.clear();
    for (const k of Object.keys(stamps)) delete stamps[k];
    errorCount = 0;
    installed = false;
}

// Installed the moment this module is evaluated: boot.js imports it before anything else.
if (typeof window !== 'undefined') install(window);
