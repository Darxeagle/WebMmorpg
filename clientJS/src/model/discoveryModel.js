import { Emitter } from '../core/emitter.js';
import * as read from './read.js';

// The journal's data: the discovery log (DiscoveryLog) and the achievements (AchievementLog), both owner-only pushes the server sends in
// the spawn burst and again after every change; there is no request packet. A log packet replaces its list as a whole (the server is
// the only truth), the one-shot DiscoveryUnlocked / AchievementUnlocked only announce (the toast) and change nothing here: the fresh
// log that follows does. Port of discovery_model.gd.
//
// Events:
//   'changed'                      a log packet landed (or the model was cleared): the window re-renders
//   'discovery_unlocked'(entry)    DiscoveryUnlocked: { id, name, xp } (xp = what the server ACTUALLY paid, 0 at the level cap)
//   'achievement_unlocked'(entry)  AchievementUnlocked: { id, name, title } (title absent when the achievement grants none)
export class DiscoveryModel extends Emitter {
    constructor() {
        super();
        /** Each: { id, name, xp, discovered }, in the server's order. */
        this.discoveries = [];
        /** The server's own counts ("N/total"); they fall back to what the entries say when the packet has no count. */
        this.total = 0;
        this.discovered = 0;
        /** Each: { id, name, description, unlocked, title } (title absent = none), in the server's order. */
        this.achievements = [];
    }

    /** `p` = { total, discovered, entries }. */
    setDiscoveryLog(p) {
        this.discoveries = entriesOf(p);
        this.total = Math.trunc(read.num(p, 'total', this.discoveries.length));
        this.discovered = Math.trunc(read.num(p, 'discovered', this.discoveries.filter((e) => read.flag(e, 'discovered')).length));
        this.emit('changed');
    }

    /** `p` = { entries }. */
    setAchievementLog(p) {
        this.achievements = entriesOf(p);
        this.emit('changed');
    }

    unlockedAchievements() {
        return this.achievements.filter((e) => read.flag(e, 'unlocked')).length;
    }

    noteDiscovery(p) {
        this.emit('discovery_unlocked', p);
    }

    noteAchievement(p) {
        this.emit('achievement_unlocked', p);
    }

    clear() {
        this.discoveries = [];
        this.total = 0;
        this.discovered = 0;
        this.achievements = [];
        this.emit('changed');
    }
}

/** Only the objects of `p.entries` (a malformed one is skipped, not an exception). */
function entriesOf(p) {
    return read.list(p, 'entries').filter((e) => e !== null && typeof e === 'object' && !Array.isArray(e));
}
