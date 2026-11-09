import { Emitter } from '../core/emitter.js';

// Shared state of everything the server describes as a moving, damageable actor (players and NPCs).
// Port of clientGodot/src/model/actor_model.gd.
//
// Movement is server-authoritative: the server sends one "leg" (start, dest, startTime, arrivalTime) and the client
// only interpolates between them against the server clock, so positionAt() is a pure function of time.
// Vectors are plain `{x, y}` objects (server px, no rotation). Timestamps are server-clock ms.
//
// Events: 'changed' (something the HUD shows changed: hp, level, mana, exp, gold, flags...).
export class ActorModel extends Emitter {
    constructor(id = 0, name = '') {
        super();
        this.id = id;
        this.name = name;
        this.pos = { x: 0, y: 0 };
        this.hp = 100;
        this.maxHp = 100;
        /** Public info; rides along on every PlayerSpawn / NpcSpawn. */
        this.level = 1;
        /**
         * Client-only: the world direction (server px) of the last move that went anywhere, {0,0} until the first one.
         * The sprite flip is decided from it against the camera's right.
         */
        this.facingDir = { x: 0, y: 0 };

        this.isMoving = false;
        this.moveStart = { x: 0, y: 0 };
        this.moveDest = { x: 0, y: 0 };
        /** Where the WHOLE walk ends; `moveDest` is only the current leg's corner for a pathfound route. */
        this.moveFinalDest = { x: 0, y: 0 };
        this.moveStartTime = 0;
        this.moveArrivalTime = 0;

        /** Interaction channel (gather...), drawn as an arc over the channeling actor. -1 = none. */
        this.channelStart = -1;
        this.channelEnd = -1;
        /** Skill cast bar (auto-attack included), same convention as the channel fields. */
        this.castStart = -1;
        this.castEnd = -1;

        // Client-only, kept from the combat packets for the sprite animation: the model never draws from them.
        /** The skill of the current / last cast as the catalog names it ("auto_attack_melee") and its class ("Combat"). */
        this.castSkillId = '';
        this.castClass = '';
        /** The cast is a dash (Charge / DashAndTouch): the attack clip plays for the whole run, not only the wind-up. */
        this.castDash = false;
        /** When this actor last took a hit (server-clock ms, -1 = never). */
        this.lastHitMs = -1;
    }

    /** `finalDest` is an `{x, y}`, or null/undefined to fall back to `dest` (e.g. a world-state snapshot spawn packet). */
    setMove(start, dest, startTime, arrivalTime, finalDest = null) {
        this.moveStart = { x: start.x, y: start.y };
        this.moveDest = { x: dest.x, y: dest.y };
        const fd = finalDest || dest;
        this.moveFinalDest = { x: fd.x, y: fd.y };
        this.moveStartTime = startTime;
        this.moveArrivalTime = arrivalTime;
        this.isMoving = true;
        if (dest.x !== start.x || dest.y !== start.y) this.facingDir = { x: dest.x - start.x, y: dest.y - start.y };
    }

    stopAt(p) {
        this.pos = { x: p.x, y: p.y };
        this.isMoving = false;
    }

    /**
     * Interpolated position at `serverMs` (server clock): a clamped linear lerp along the current leg.
     * A leg with no duration (arrival <= start) is already at its destination (the old client returned NaN here).
     * Pass `out` to reuse an object across frames; the result is always `out` (or a fresh `{x, y}`).
     */
    positionAt(serverMs, out = { x: 0, y: 0 }) {
        if (!this.isMoving) {
            out.x = this.pos.x;
            out.y = this.pos.y;
            return out;
        }
        const duration = this.moveArrivalTime - this.moveStartTime;
        let t = 1;
        if (duration > 0) {
            t = (serverMs - this.moveStartTime) / duration;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
        }
        out.x = this.moveStart.x + (this.moveDest.x - this.moveStart.x) * t;
        out.y = this.moveStart.y + (this.moveDest.y - this.moveStart.y) * t;
        return out;
    }

    setHp(value) {
        this.hp = value;
        this.emit('changed');
    }

    /** hp and max hp together (ActorHealed carries both: a level-up heal also raises the maximum), one change notification. */
    setHealth(hp, maxHp) {
        this.hp = hp;
        this.maxHp = maxHp;
        this.emit('changed');
    }

    setCast(startMs, endMs) {
        this.castStart = startMs;
        this.castEnd = endMs;
    }

    /** What the current cast is (skill id / class as the catalog names them, '' if unknown). */
    setCastInfo(skillId, skillClass, dash = false) {
        this.castSkillId = skillId;
        this.castClass = skillClass;
        this.castDash = dash;
    }

    clearCast() {
        this.castStart = -1;
        this.castEnd = -1;
        this.castSkillId = '';
        this.castClass = '';
        this.castDash = false;
    }

    setChannel(startMs, endMs) {
        this.channelStart = startMs;
        this.channelEnd = endMs;
    }

    /** A hit landed on this actor at `serverMs` (server clock). */
    noteHit(serverMs) {
        this.lastHitMs = serverMs;
    }

    /** Turns to look from `from` toward `to` (both server px); nothing changes when they are the same point. */
    faceToward(from, to) {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        if (dx * dx + dy * dy > 1) this.facingDir = { x: dx, y: dy };
    }

    /** Speed (px/s) of the current leg, from its length and duration; 0 when it has no duration. */
    legSpeedPxS() {
        const seconds = (this.moveArrivalTime - this.moveStartTime) / 1000;
        if (!(seconds > 0)) return 0;
        return Math.hypot(this.moveDest.x - this.moveStart.x, this.moveDest.y - this.moveStart.y) / seconds;
    }
}
