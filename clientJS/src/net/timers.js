// The timer functions the net layer uses, behind one injectable object so tests can pass their own (or use vitest
// fake timers: these wrappers look the globals up at call time, so fake timers installed later are picked up).

export const defaultTimers = {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h),
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (h) => globalThis.clearInterval(h),
};
