// Server-time clock (D13). Every timestamp in a payload (startTime, arrivalTime, castEnd, expiresAt...) is server epoch
// ms; positions are interpolated on that clock. offset = serverTime - localNow, taken from AuthResult and from every
// Pong as Godot does (no round-trip correction), but of the last 5 Pong samples the one with the LOWEST round trip
// wins: a fast round trip has the least queueing noise in it, so the offset stays smooth.

const WINDOW = 5;

export class Clock {
    /** @param {{now?: () => number}} [opts] `now` is the local clock (Date.now by default); tests pass a fake. */
    constructor({ now = () => Date.now() } = {}) {
        this._local = now;
        this.offset = 0;
        this._samples = [];
    }

    /** Local epoch ms. */
    localNow() {
        return this._local();
    }

    /** Server epoch ms (integer). */
    now() {
        return Math.round(this._local() + this.offset);
    }

    /** One sample: `serverTime` was just received (local time = now). `rtt` is the ping's round trip, unknown for AuthResult. */
    addSample(serverTime, rtt = Infinity) {
        const t = Number(serverTime);
        if (!Number.isFinite(t)) return;
        this._samples.push({ offset: t - this._local(), rtt });
        if (this._samples.length > WINDOW) this._samples.shift();
        let best = this._samples[0];
        for (const s of this._samples) {
            if (s.rtt <= best.rtt) best = s; // ties go to the newer sample
        }
        this.offset = best.offset;
    }

    /** Godot's Clock.sync_to_server: a sample without a round trip. */
    syncToServer(serverTime) {
        this.addSample(serverTime);
    }

    /** Forget every sample (a new connection starts from scratch; the offset itself is kept until the first new sample). */
    reset() {
        this._samples.length = 0;
    }
}
