import { ActorModel } from './actorModel.js';
import * as read from './read.js';

// A player character: the local one (GameState.selfPlayer) or someone else in view. Port of player_model.gd.
// Events: 'changed' (from ActorModel), 'level_up' (owner-only flourish trigger).
export class PlayerModel extends ActorModel {
    constructor(id = 0, name = '') {
        super(id, name);
        // Placeholder until the first PlayerSpawn lands.
        this.pos = { x: 400, y: 300 };
        this.gold = 0;
        /** Owner-only: ExpUpdate is only ever sent to the player it belongs to. */
        this.exp = 0;
        this.expToNext = 100;
        /** The level cap, from ExpUpdate.maxLevel (0 = the server did not say: no cap is assumed). At the cap the EXP bar reads full, "MAX". */
        this.maxLevel = 0;
        /**
         * Owner-only mana. The server only pushes it on a change (and in the post-Spawned burst), so it stays
         * "unknown" (hasMana === false) until the first update.
         */
        this.hasMana = false;
        this.mp = 0;
        this.maxMp = 0;
        /** PvP status, public info (PlayerSpawn + FlagStateChanged): purple name while flagged, red once PK. */
        this.isFlagged = false;
        this.isPk = false;
        /** Server-clock ms when the flag runs out (0 = unknown / not flagged). */
        this.flagExpiresAt = 0;
    }

    /** Applies a PlayerSpawn payload (self or other player). */
    applySpawn(p) {
        if (read.text(p, 'name') !== '') this.name = read.text(p, 'name');
        if (p.hp != null) this.hp = read.num(p, 'hp');
        if (p.maxHp != null) this.maxHp = read.num(p, 'maxHp');
        if (p.level != null) this.level = Math.trunc(read.num(p, 'level'));
        if (p.isFlagged != null) this.isFlagged = Boolean(p.isFlagged);
        if (p.isPk != null) this.isPk = Boolean(p.isPk);
        if (p.flagExpiresAt != null) this.flagExpiresAt = read.num(p, 'flagExpiresAt');
        if (p.isMoving) {
            this.setMove(read.vec(p.start), read.vec(p.dest), read.num(p, 'startTime'), read.num(p, 'arrivalTime'),
                read.optVec(p.finalDest));
        } else {
            this.stopAt(read.vec(p.pos));
        }
        this.emit('changed');
    }

    setMana(mp, maxMp) {
        this.hasMana = true;
        this.mp = mp;
        this.maxMp = maxMp;
        this.emit('changed');
    }

    /** `maxLevel` < 0 or omitted = the packet did not carry it: keep what we know. */
    setExperience(level, exp, expToNext, maxLevel = -1) {
        if (maxLevel >= 0) this.maxLevel = maxLevel;
        this.level = level;
        this.exp = exp;
        this.expToNext = expToNext;
        this.emit('changed');
    }

    /** At the level cap (maxLevel 0 = no cap known, never maxed). */
    isMaxLevel() {
        return this.maxLevel > 0 && this.level >= this.maxLevel;
    }

    setGold(value) {
        this.gold = value;
        this.emit('changed');
    }

    setFlags(flagged, pk, flagExpiresAt) {
        this.isFlagged = flagged;
        this.isPk = pk;
        if (flagExpiresAt !== undefined) this.flagExpiresAt = flagExpiresAt;
        this.emit('changed');
    }
}
