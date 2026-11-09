// Which cell of its sprite set an actor shows right now: the pure state machine behind an animated token. Port of
// clientGodot/src/logic/actor_animator.gd. One instance per animated view, fed every frame through one reusable AnimInput (no allocation per
// frame), answering with plain fields. No clock, no nodes, no models: every time it needs is in the input (server-clock ms) or the dt.
//
// Priority, highest first (the first state whose condition holds AND whose clip the set has; a missing clip means that state is skipped, only
// `idle` is required): CAST, GATHER, HIT, LOCOMOTION, IDLE. There is no DEAD state: a corpse (hp 0, kept by the server until its NpcDespawn) is fed a neutral input by the draw-list builder and a dt of 0, so it stands on its idle frame.
//
// Attack timing: the server resolves the hit at castEnd, so the cast progress 0..1 IS the wind-up of the attack: while the timer runs the clip's
// frames 0..strike-1 are spread over it, the `strike` frame appears exactly at castEnd and the rest of the clip plays at its own fps from there,
// the strike pose held at least MIN_STRIKE_HOLD_MS.
// A dash (Charge, DashAndTouch: `castDash`) has no wind-up: the cast ends the moment the run starts. So the actor flies in the strike pose (the owner's
// rule for every dash-with-attack) and the rest of the attack clip plays when the run ends, i.e. when the hit lands.
import { facingLeft, facingSector } from './worldSpace.js';

export const State = Object.freeze({ IDLE: 0, LOCOMOTION: 1, HIT: 2, GATHER: 3, CAST: 4 });

/** A flinch never starts sooner than this after the previous flinch started. */
export const HIT_MIN_INTERVAL_MS = 700;
/** A flinch / strike is shown at least this long even if its clip is shorter. */
export const MIN_ONE_SHOT_MS = 250;
export const MIN_STRIKE_HOLD_MS = 250;
/** No release of a cast clip lasts longer than this after castEnd. */
export const MAX_RELEASE_MS = 5000;
export const RATE_MIN = 0.5;
export const RATE_MAX = 2.0;
/** A dash run lasts at most this long after its cast began; a pause in motion shorter than this is the gap between two hops of a homing dash. */
export const MAX_DASH_MS = 3000;
export const DASH_GAP_MS = 120;
/** A leg faster than the walk clip's ref_speed times this runs (when the set has a run clip). */
export const RUN_SPEED_FACTOR = 1.6;
export const BOB_STEP_PX = 0.5;
export const SWAY_STEP_RAD = 0.002;

const CLIP_IDLE = 'idle';
const CLIP_WALK = 'walk';
const CLIP_RUN = 'run';
const CLIP_HIT = 'hit';
const CLIP_GATHER = 'gather';
const TAU = Math.PI * 2;

const fposmod = (a, b) => ((a % b) + b) % b;
const snapped = (v, step) => Math.round(v / step) * step;

/** What the view tells the animator each frame. Refill every field; the animator keeps no reference to it. */
export class AnimInput {
    constructor() {
        this.actorId = 0;
        /** Server-clock ms, the clock of every timestamp below. */
        this.nowMs = 0;
        /** ActorModel.facingDir (server px direction, 0,0 = unknown). */
        this.headingX = 0;
        this.headingY = 0;
        this.isMoving = false;
        this.destX = 0;
        this.destY = 0;
        this.finalDestX = 0;
        this.finalDestY = 0;
        this.arrivalMs = 0;
        this.speedPxS = 0;
        /** 0..1 while the cast timer runs, -1 otherwise; castEndMs -1 = none / interrupted. */
        this.castProgress = -1;
        this.castEndMs = -1;
        this.castSkillId = '';
        this.castClass = '';
        /** The cast is a dash: the attack clip runs for the whole travel. */
        this.castDash = false;
        /** 0..1 while a channel (gather) runs, -1 otherwise. */
        this.channelProgress = -1;
        /** ActorModel.lastHitMs (-1 = never hit). */
        this.lastHitMs = -1;
    }
}

/** Whether the actor is walking: moving, and not past the predicted arrival of its FINAL leg (it keeps walking between the legs of a route). */
export function isWalking(isMoving, destX, destY, finalDestX, finalDestY, arrivalMs, nowMs) {
    return isMoving && !(nowMs >= arrivalMs && destX === finalDestX && destY === finalDestY);
}

/** The walk cycle's rate for a leg of `speedPxS` on a clip whose cycle looks right at `refSpeed` (0 = no scaling). */
export function cycleRate(speedPxS, refSpeed) {
    if (refSpeed <= 0) return 1;
    return Math.min(RATE_MAX, Math.max(RATE_MIN, speedPxS / refSpeed));
}

/** A repeatable fraction 0..1 per actor id (golden-ratio steps spread neighbouring ids far apart). */
export function idlePhaseOffset(actorId) {
    return fposmod(actorId * 0.6180339887498949, 1);
}

/** The bob of `amplitudePx` at `cycle` (0..1 of one period): 0 at the start, the full amplitude half-way, snapped to BOB_STEP_PX. */
export function bobAt(amplitudePx, cycle) {
    return snapped(amplitudePx * 0.5 * (1 - Math.cos(TAU * cycle)), BOB_STEP_PX);
}

/** The rock of `amplitudeRad` at `cycle`: 0 at the start, a full swing each way, snapped to SWAY_STEP_RAD. */
export function swayAt(amplitudeRad, cycle) {
    return snapped(amplitudeRad * Math.sin(TAU * cycle), SWAY_STEP_RAD);
}

export class ActorAnimator {
    constructor() {
        this.reset();
    }

    /** Back to the state of a new animator (a different set was assigned to the view). */
    reset() {
        this.state = State.IDLE;
        this.clip = '';
        this.frame = 0;
        this.sheet = 0;
        this.column = 0;
        this.row = 0;
        this.mirrored = false;
        /** The facing sector (0 S .. 7 SW), -1 before the first update and always for a one-row set. */
        this.sector = -1;
        /** Vertical offset of the picture, world px. */
        this.bobPx = 0;
        /** Tilt of the picture about the feet, radians. */
        this.swayRad = 0;
        this._active = null;
        this._timeS = 0;
        this._phase = 0;
        this._flinchStartMs = -1e18;
        this._seenHitMs = -1;
        this._dashing = false;
        this._lastDashMoveMs = -1e18;
        /** When the last dash run ended (server ms), -1 while none: the strike pose is timed from it, not from the cast's own end. */
        this._dashEndMs = -1;
        /** The castEnd of the dash whose run already ended, -1 while none: that cast cannot start a run again. */
        this._dashDoneCastMs = -1;
    }

    /** Advances by `dt` seconds and picks the cell for `input`. True when the clip, frame, sector or mirroring changed. */
    update(def, input, dt) {
        const wasClip = this.clip;
        const wasFrame = this.frame;
        const wasSector = this.sector;
        const wasMirrored = this.mirrored;
        this._timeS += dt;
        if (def.isOneRow()) {
            // The art faces right and the client mirrors it: the owner's 1-degree rule, not the sector table.
            this.row = 0;
            this.mirrored = facingLeft(input.headingX, input.headingY, this.mirrored);
        } else {
            this.sector = facingSector(input.headingX, input.headingY, this.sector);
            this.row = def.rowOf(this.sector);
            this.mirrored = def.mirroredOf(this.sector) === 1;
        }
        this.bobPx = 0;
        this.swayRad = 0;
        this._trackDash(input);
        if (this._tryCast(def, input)) this.state = State.CAST;
        else if (this._tryGather(def, input, dt)) this.state = State.GATHER;
        else if (this._tryHit(def, input)) this.state = State.HIT;
        else if (this._tryLocomotion(def, input, dt)) this.state = State.LOCOMOTION;
        else { this._idle(def, input, dt); this.state = State.IDLE; }
        const c = this._active;
        this.sheet = c.sheetOf(this.frame);
        this.column = c.columnOf(this.frame);
        this.clip = c.name;
        return this.clip !== wasClip || this.frame !== wasFrame || this.sector !== wasSector || this.mirrored !== wasMirrored;
    }

    /** Follows the run of a dash cast: `_dashing` while the actor travels (a short pause between two hops still counts), `_dashEndMs` once it stopped. */
    _trackDash(input) {
        const inRun = input.castDash && input.castEndMs >= 0 && input.nowMs - input.castEndMs < MAX_DASH_MS;
        if (!inRun) {
            this._dashing = false;
            this._dashEndMs = -1;
            this._dashDoneCastMs = -1;
            return;
        }
        // This cast's run is over (`_dashEndMs` times the landing): walking again within the 3 s window is plain locomotion, not the dash.
        if (input.castEndMs === this._dashDoneCastMs) return;
        if (isWalking(input.isMoving, input.destX, input.destY, input.finalDestX, input.finalDestY, input.arrivalMs, input.nowMs)) {
            this._dashing = true;
            this._dashEndMs = -1;
            this._lastDashMoveMs = input.nowMs;
        } else if (this._dashing && input.nowMs - this._lastDashMoveMs >= DASH_GAP_MS) {
            this._dashing = false;
            this._dashEndMs = input.nowMs;
            this._dashDoneCastMs = input.castEndMs;
        }
    }

    _tryCast(def, input) {
        const windingUp = input.castProgress >= 0;
        const endMs = this._dashEndMs >= 0 ? this._dashEndMs : input.castEndMs;
        let releasing = false;
        if (!windingUp && endMs >= 0) {
            const since = input.nowMs - endMs;
            releasing = since >= 0 && since < MAX_RELEASE_MS;
        }
        if (!(windingUp || releasing || this._dashing)) return false;
        const c = def.clip(def.clipForSkill(input.castSkillId, input.castClass));
        if (!c) return false;
        if (this._dashing && !windingUp) {
            this._select(c, 0);
            this.frame = Math.min(c.strike, c.frameCount() - 1); // the strike pose is held for the whole run; the rest of the clip plays on landing
            return true;
        }
        if (windingUp) {
            this._select(c, 0);
            this.frame = Math.min(Math.trunc(input.castProgress * c.strike), Math.max(c.strike - 1, 0));
            return true;
        }
        const after = input.nowMs - endMs;
        const hold = Math.max(((c.frameCount() - c.strike) / c.fps) * 1000, MIN_STRIKE_HOLD_MS);
        if (after >= hold) return false;
        this._select(c, 0);
        this.frame = Math.min(c.strike + Math.trunc((after / 1000) * c.fps), c.frameCount() - 1);
        return true;
    }

    _tryGather(def, input, dt) {
        if (input.channelProgress < 0) return false;
        const c = def.clip(CLIP_GATHER);
        if (!c) return false;
        this._loop(c, dt, 1, 0);
        return true;
    }

    _tryHit(def, input) {
        const c = def.clip(CLIP_HIT);
        if (!c) return false;
        if (input.lastHitMs > this._seenHitMs) {
            this._seenHitMs = input.lastHitMs;
            if (input.lastHitMs - this._flinchStartMs >= HIT_MIN_INTERVAL_MS) this._flinchStartMs = input.lastHitMs;
        }
        const elapsed = input.nowMs - this._flinchStartMs;
        if (elapsed < 0 || elapsed >= Math.max(c.durationMs(), MIN_ONE_SHOT_MS)) return false;
        this._select(c, 0);
        this.frame = Math.min(Math.trunc((elapsed / 1000) * c.fps), c.frameCount() - 1);
        return true;
    }

    _tryLocomotion(def, input, dt) {
        if (!isWalking(input.isMoving, input.destX, input.destY, input.finalDestX, input.finalDestY, input.arrivalMs, input.nowMs)) return false;
        const walk = def.clip(CLIP_WALK);
        const run = def.clip(CLIP_RUN);
        let c = walk;
        if (run && (!walk || (walk.refSpeed > 0 && input.speedPxS > walk.refSpeed * RUN_SPEED_FACTOR))) c = run;
        if (!c) return false;
        this._loop(c, dt, cycleRate(input.speedPxS, c.refSpeed), 0);
        // Two hops per cycle (one per step), the lowest point on each step's first frame.
        this.bobPx = bobAt(def.walkBobPx, fposmod((this._phase / c.frameCount()) * 2, 1));
        // One full left-right rock per cycle (two steps).
        this.swayRad = swayAt(def.walkSwayRad, fposmod(this._phase / c.frameCount(), 1));
        return true;
    }

    _idle(def, input, dt) {
        const offset = idlePhaseOffset(input.actorId);
        const c = def.clip(CLIP_IDLE);
        this._loop(c, dt, 1, offset * c.frameCount());
        if (def.idleBobPx > 0) this.bobPx = bobAt(def.idleBobPx, fposmod(def.idleBobHz * this._timeS + offset, 1));
    }

    /** Makes `c` the active clip; a different clip than last frame restarts at `startPhase` frames. */
    _select(c, startPhase) {
        if (c !== this._active) {
            this._active = c;
            this._phase = startPhase;
        }
    }

    /** Plays `c` looping (or clamped on its last frame when it does not loop) at `rate` x its fps. */
    _loop(c, dt, rate, startPhase) {
        this._select(c, startPhase);
        const count = c.frameCount();
        this._phase += dt * c.fps * rate;
        if (c.loop) this._phase = fposmod(this._phase, count);
        else this._phase = Math.min(this._phase, count - 0.001);
        this.frame = Math.min(Math.trunc(this._phase), count - 1);
    }
}
