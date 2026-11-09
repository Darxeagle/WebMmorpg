import { roundAway } from './fmt.js';

// Pure math behind the joystick's MoveDir stream: server compass degrees and when to (re)send one. Port of
// stick_math.gd.

/** A new direction is sent at once when it differs from the last one sent by at least this much. */
export const TURN_DEG = 6.0;
/** Hard cap on the send rate (10 Hz): nothing, not even a turn, goes out sooner than this after the last send. */
export const MIN_GAP_MS = 100.0;
/** While held, the direction is re-sent at least this often so the server's ~1 s walking leg never runs dry (2.5 Hz). */
export const KEEPALIVE_MS = 400.0;

const mod = (a, b) => ((a % b) + b) % b;

/**
 * The server's compass bearing of a ground direction `{x, y}` (server px space, +y down): 0 = +x (east), 90 = +y
 * (south), clockwise on screen, exactly what MovementController.Displace takes. Float in [0, 360).
 */
export function compassDegrees(dir) {
    return mod((Math.atan2(dir.y, dir.x) * 180) / Math.PI, 360);
}

/** The wire value of MoveDir: compassDegrees rounded to a whole degree, integer 0..359. */
export function serverDegrees(dir) {
    return mod(roundAway(compassDegrees(dir)), 360);
}

/** Smallest angle between two bearings, degrees in [0, 180]. */
export function angleBetweenDeg(a, b) {
    const d = mod(a - b, 360);
    return Math.min(d, 360 - d);
}

/**
 * Whether a held stick should send its direction now. `sentDeg` / `sentMs` describe the last MoveDir that went out (pass
 * -Infinity for `sentMs` when none did); `deg` is the direction the thumb points at this moment.
 */
export function shouldSend(sentDeg, deg, sentMs, nowMs) {
    const gap = nowMs - sentMs;
    if (gap < MIN_GAP_MS) return false;
    if (gap >= KEEPALIVE_MS) return true;
    return angleBetweenDeg(sentDeg, deg) >= TURN_DEG;
}
