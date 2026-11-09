// "N quick taps in a row" detector for the hidden debug-panel trigger (5 taps on the player's name). Pure: the clock is injectable.

/**
 * @param {{count?: number, gapMs?: number, now?: () => number}} [opts] count taps, each at most gapMs after the previous one
 * @returns {{tap: () => boolean, reset: () => void}} tap() returns true on the tap that completes a run (the counter then starts over)
 */
export function createTapCounter({ count = 5, gapMs = 800, now = () => Date.now() } = {}) {
    let n = 0;
    let lastAt = -Infinity;
    return {
        tap() {
            const t = now();
            n = t - lastAt <= gapMs ? n + 1 : 1;
            lastAt = t;
            if (n >= count) {
                n = 0;
                return true;
            }
            return false;
        },
        reset() {
            n = 0;
            lastAt = -Infinity;
        },
    };
}
