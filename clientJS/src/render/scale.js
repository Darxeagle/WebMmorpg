// Render-resolution policy (D10): the canvas backing store is css size x `scale`, scale <= min(devicePixelRatio, 2), and a controller driven by
// the frame interval moves it down a rung when frames run long and back up when there is headroom. Pure: feed it frame times.
// GPU time is not observable on mobile, so only the rAF interval is used.

// Rungs are fractions of the device pixel ratio (capped at DPR_CAP): the canvas starts at the full density (a soft world on a
// phone was the complaint) and only steps down a little when frames run long; it never drops below 0.7 of native density.
export const LADDER = [1, 0.85, 0.7];
export const DPR_CAP = 3;
const WINDOW = 60;           // frames per measurement window
const WARMUP = 30;           // frames used to learn the display interval (60 / 90 / 120 Hz)
const MIN_CHANGE_GAP_MS = 4000;
const MAX_CHANGES_PER_MIN = 3;
const UP_AFTER_MS = 10000;
const GRACE_FRAMES = 1200; // about 20 s at 60 fps

/** The usable rungs for a device: LADDER clamped by dpr, duplicates removed, best first. */
export function effectiveLadder(dpr, cap = DPR_CAP) {
    const top = Math.max(1, Math.min(dpr, cap));
    return LADDER.map((f) => Math.round(top * f * 100) / 100);
}

/** The rung index to start at: the remembered one if it is on the ladder, else the top one (full density). `strong` is kept for callers; it no longer lowers the start. */
export function startRung(ladder, strong, remembered) {
    if (typeof remembered === 'number') {
        const i = ladder.findIndex((v) => Math.abs(v - remembered) < 1e-6);
        if (i >= 0) return i;
    }
    return 0;
}

export class ScaleController {
    /**
     * @param {{dpr: number, strong?: boolean, remembered?: number|null, minRung?: number}} opts minRung: never use a better rung than this one
     *   (the safe-GL configuration starts at, and stays on, rung 1 or lower)
     */
    constructor(opts) {
        this.ladder = effectiveLadder(opts.dpr);
        this.minRung = Math.min(Math.max(0, opts.minRung | 0), this.ladder.length - 1);
        this.rung = Math.max(this.minRung, startRung(this.ladder, !!opts.strong, opts.remembered));
        this.interval = 1000 / 60;
        this._warm = new Float32Array(WARMUP);
        this._warmN = 0;
        this._win = new Float32Array(WINDOW);
        this._winN = 0;
        this._cpuSum = 0;
        this._slowWindows = 0;
        this._windowsSeen = 0;
        this._grace = opts.graceFrames === undefined ? GRACE_FRAMES : opts.graceFrames;
        this._goodSince = -1;
        this._lastChange = -Infinity;
        this._changes = [];     // times of recent changes
        this._downs = [];       // times of recent downs
    }

    get scale() { return this.ladder[this.rung]; }

    /**
     * Feeds one frame interval `dt` (ms) at time `now` (ms), plus the JS time the frame took (`cpu`, ms; the interval itself cannot show
     * headroom under vsync). Returns the new scale when the rung changed, else 0. Intervals over 250 ms (a hidden tab, a hitch) are ignored.
     */
    frame(dt, now, cpu = -1) {
        if (!(dt > 0) || dt > 250) return 0;
        if (this._warmN < WARMUP) {
            this._warm[this._warmN++] = dt;
            if (this._warmN === WARMUP) {
                const s = Float32Array.from(this._warm).sort();
                this.interval = Math.min(34, Math.max(6, s[WARMUP >> 1]));
            }
            return 0;
        }
        this._win[this._winN] = dt;
        this._cpuSum += cpu >= 0 ? cpu : dt * 0.7;
        if (++this._winN < WINDOW) return 0;
        this._winN = 0;
        let sum = 0;
        for (let i = 0; i < WINDOW; i++) sum += this._win[i];
        const avg = cpu >= 0 ? this._cpuSum / WINDOW * 1.4 : sum / WINDOW; // cpu 50 % of the interval counts as "0.7 loaded"
        this._cpuSum = 0;
        const p95 = Float32Array.from(this._win).sort()[Math.floor(WINDOW * 0.95)];
        return this._decide(p95, avg, now);
    }

    _decide(p95, avg, now) {
        // The first seconds are tile loading and shader compiles: never judge the device by them (a soft canvas is worse than a slow start).
        if (++this._windowsSeen * WINDOW < this._grace) return 0;
        const iv = this.interval;
        const slow = p95 > iv * 1.25;
        this._slowWindows = slow ? this._slowWindows + 1 : 0;
        const canChange = now - this._lastChange >= MIN_CHANGE_GAP_MS && this._recent(this._changes, now) < MAX_CHANGES_PER_MIN;
        if (this._slowWindows >= 2 && canChange && this.rung < this.ladder.length - 1) {
            this.rung++;
            this._slowWindows = 0;
            this._goodSince = -1;
            return this._changed(now, true);
        }
        const good = p95 < iv * 1.1 && avg < iv * 0.7;
        if (!good) { this._goodSince = -1; return 0; }
        if (this._goodSince < 0) this._goodSince = now;
        if (now - this._goodSince >= UP_AFTER_MS && canChange && this.rung > this.minRung && this._recent(this._downs, now) < 2) {
            this.rung--;
            this._goodSince = -1;
            return this._changed(now, false);
        }
        return 0;
    }

    _recent(list, now) {
        while (list.length && now - list[0] > 60000) list.shift();
        return list.length;
    }

    _changed(now, down) {
        this._lastChange = now;
        this._changes.push(now);
        if (down) this._downs.push(now);
        return this.scale;
    }
}
